import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiException,
  ChainApexBridgeEnum,
  CreateBitcoinTransactionDto,
  CreateBitcoinTransactionFullResponseDto,
  TransactionStatusEnum,
} from "@/swagger/apexBridgeApiService";
import {
  BITCOIN_FEE_CHANGED_MESSAGE,
  BITCOIN_SUBMIT_CHECK_MESSAGE,
  BITCOIN_SUBMIT_UNKNOWN_MESSAGE,
  resendBitcoinTx,
  signAndSubmitBitcoinTx,
} from "@/lib/bridging/submitTx";

const { checkActiveAddress, signPsbt, submit } = vi.hoisted(() => ({
  checkActiveAddress: vi.fn(),
  signPsbt: vi.fn(),
  submit: vi.fn(),
}));
vi.mock("@/lib/wallet/btcWallet", () => ({
  default: { checkActiveAddress, signPsbt },
}));
vi.mock("@/lib/api/transaction", () => ({
  submitBitcoinTransactionAction: submit,
  layerZeroTransferAction: vi.fn(),
}));

const TX_HASH = "ab".repeat(32);

const dto = new CreateBitcoinTransactionDto({
  senderAddress: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
  destinationAddress: "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9",
  originChain: ChainApexBridgeEnum.Bitcoin,
  destinationChain: ChainApexBridgeEnum.Nexus,
  amount: "5000",
  tokenID: 20,
});
const created = CreateBitcoinTransactionFullResponseDto.fromJS({
  bridgingTx: {
    btcTx: { psbt: "unsigned", inputCount: 3, txFee: "300", feeRate: 2 },
    bridgingFee: "2000",
    operationFee: "500",
    amount: "5000",
    tokenID: 20,
  },
});
const settled = async <T>(result: Promise<T>) => {
  result.catch(() => undefined);
  await vi.runAllTimersAsync();
  return result;
};
const run = (shownNetworkFee: string | undefined = "300") =>
  settled(
    signAndSubmitBitcoinTx(dto, created, shownNetworkFee, () => undefined),
  );
const resend = () => settled(resendBitcoinTx(dto));
const refusal = (message: string) =>
  new ApiException("Bad Request", 400, JSON.stringify({ message }), {}, null);

beforeEach(() => {
  vi.useFakeTimers();
  signPsbt.mockResolvedValue("signed");
});
afterEach(async () => {
  // an answer ends what a test left unanswered
  submit.mockReset().mockResolvedValue({ txHash: TX_HASH });
  await resend();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("signAndSubmitBitcoinTx", () => {
  it("submits what the wallet signed, and shows it as pending", async () => {
    submit.mockResolvedValue({ txHash: TX_HASH });
    const pending = await run();

    expect(signPsbt).toHaveBeenCalledWith("unsigned", 3);
    expect(submit).toHaveBeenCalledWith("signed");
    expect(pending).toMatchObject({ originChain: "bitcoin", txHash: TX_HASH });
    expect(pending.tx).toMatchObject({
      amount: "7500",
      nativeTokenAmount: "0",
      status: TransactionStatusEnum.Pending,
    });
  });

  it("asks again when the answer got lost, without signing again", async () => {
    submit
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ txHash: TX_HASH });

    await expect(run()).resolves.toMatchObject({ txHash: TX_HASH });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(signPsbt).toHaveBeenCalledTimes(1);
  });

  it("does not repeat a refused transaction", async () => {
    submit.mockRejectedValue(
      new ApiException(
        "Bad Request",
        400,
        JSON.stringify({ message: "inputs are spent" }),
        {},
        null,
      ),
    );
    await expect(run()).rejects.toThrow("inputs are spent");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a lost answer", new TypeError("Failed to fetch")],
    ["a 502", new ApiException("Bad Gateway", 502, "{}", {}, null)],
  ])("does not call it refused after %s", async (_, first) => {
    submit
      .mockRejectedValueOnce(first)
      .mockRejectedValue(
        new ApiException(
          "Bad Request",
          400,
          JSON.stringify({ message: "funds are already spent" }),
          {},
          null,
        ),
      );
    await expect(run()).rejects.toThrow(BITCOIN_SUBMIT_CHECK_MESSAGE);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("warns that the transaction may have been sent if there is never an answer", async () => {
    submit.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(run()).rejects.toThrow(BITCOIN_SUBMIT_UNKNOWN_MESSAGE);
  });

  it("sends the same transaction when the same funds are moved again", async () => {
    submit.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(run()).rejects.toThrow(BITCOIN_SUBMIT_UNKNOWN_MESSAGE);

    const other = new CreateBitcoinTransactionDto({ ...dto, amount: "6000" });
    await expect(resendBitcoinTx(other)).resolves.toBeUndefined();

    submit.mockReset().mockResolvedValue({ txHash: TX_HASH });
    await expect(resend()).resolves.toMatchObject({ txHash: TX_HASH });
    expect(submit).toHaveBeenCalledExactlyOnceWith("signed");
    expect(signPsbt).toHaveBeenCalledTimes(1);

    // answered, so the next one is a new deposit
    await expect(resend()).resolves.toBeUndefined();
  });

  it("forgets an unanswered transaction once it is refused", async () => {
    submit.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(run()).rejects.toThrow(BITCOIN_SUBMIT_UNKNOWN_MESSAGE);

    submit.mockReset().mockRejectedValue(refusal("funds are already spent"));
    await expect(resend()).rejects.toThrow(BITCOIN_SUBMIT_CHECK_MESSAGE);
    await expect(resend()).resolves.toBeUndefined();
  });

  it.each([
    ["much lower than the real one", "199"],
    ["missing", ""],
  ])("does not sign if the shown fee is %s", async (_, shown) => {
    await expect(run(shown)).rejects.toThrow(BITCOIN_FEE_CHANGED_MESSAGE);
    expect(signPsbt).not.toHaveBeenCalled();
  });

  it("signs with a fee up to half as much again as shown", async () => {
    submit.mockResolvedValue({ txHash: TX_HASH });
    await expect(run("200")).resolves.toMatchObject({ txHash: TX_HASH });
  });

  it("does not sign with another account than the form showed", async () => {
    checkActiveAddress.mockRejectedValue(new Error("account changed"));
    await expect(run()).rejects.toThrow("account changed");
    expect(checkActiveAddress).toHaveBeenCalledWith(dto.senderAddress);
    expect(signPsbt).not.toHaveBeenCalled();
  });

  it("submits nothing the user did not sign", async () => {
    signPsbt.mockRejectedValue(new Error("User rejected the request"));
    await expect(run()).rejects.toThrow("User rejected the request");
    expect(submit).not.toHaveBeenCalled();
  });
});
