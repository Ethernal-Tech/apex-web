import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiException,
  ChainApexBridgeEnum,
  CreateBitcoinTransactionDto,
  CreateBitcoinTransactionFullResponseDto,
  TransactionStatusEnum,
} from "@/swagger/apexBridgeApiService";
import {
  BITCOIN_SUBMIT_UNKNOWN_MESSAGE,
  signAndSubmitBitcoinTx,
} from "@/lib/bridging/submitTx";

const { signPsbt, submit } = vi.hoisted(() => ({
  signPsbt: vi.fn(),
  submit: vi.fn(),
}));
vi.mock("@/lib/wallet/btcWallet", () => ({ default: { signPsbt } }));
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
const run = async () => {
  const result = signAndSubmitBitcoinTx(dto, created, () => undefined);
  result.catch(() => undefined);
  await vi.runAllTimersAsync();
  return result;
};

beforeEach(() => {
  vi.useFakeTimers();
  signPsbt.mockResolvedValue("signed");
});
afterEach(() => {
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
    await expect(run()).rejects.toThrow(BITCOIN_SUBMIT_UNKNOWN_MESSAGE);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("warns that the transaction may have been sent if there is never an answer", async () => {
    submit.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(run()).rejects.toThrow(BITCOIN_SUBMIT_UNKNOWN_MESSAGE);
  });

  it("submits nothing the user did not sign", async () => {
    signPsbt.mockRejectedValue(new Error("User rejected the request"));
    await expect(run()).rejects.toThrow("User rejected the request");
    expect(submit).not.toHaveBeenCalled();
  });
});
