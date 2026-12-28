import { afterEach, describe, expect, it, vi } from "vitest";
import type { ISettingsState } from "@/lib/api/settings";
import { estimateBridgeFees } from "@/lib/bridging/estimateFees";
import {
  ApiException,
  type CreateBitcoinTransactionDto,
} from "@/swagger/apexBridgeApiService";

const SENDER = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";
const { getFee } = vi.hoisted(() => ({ getFee: vi.fn() }));
vi.mock("@/lib/wallet/btcWallet", () => ({
  default: { getAddress: () => SENDER, getPublicKey: () => "02ab" },
}));
vi.mock("@/lib/api/transaction", () => ({
  getBitcoinTransactionFeeAction: getFee,
}));

const directionConfig = {
  bitcoin: {
    destChain: { nexus: [{ srcTokenID: 20, dstTokenID: 21 }] },
    tokens: { 20: { chainSpecific: "btc" } },
  },
};
const settings = {
  settingsPerMode: {
    skyline: {
      bridgingSettings: {
        minChainFeeForBridging: { bitcoin: "1000" },
        minOperationFee: { bitcoin: "300" },
        minColCoinsAllowedToBridge: { bitcoin: "100" },
        maxAmountAllowedToBridge: "0",
        bitcoinMaxAmountAllowedToBridgeSats: { bitcoin: 100_000_000 },
        directionConfig,
      },
    },
  },
  directionConfig,
} as unknown as ISettingsState;

const BALANCE = 450_000;
const NETWORK_FEE = 700;

const estimate = (amountDisplay: string) =>
  estimateBridgeFees({
    settings,
    srcChain: "bitcoin",
    dstChain: "nexus",
    senderAddress: SENDER,
    destinationAddress: "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9",
    amountDisplay,
    tokenID: 20,
    currencyID: 20,
    currencyBalanceDfm: String(BALANCE),
  });

/** Answers like cardano-api for a wallet with BALANCE satoshis. */
const answer = async (dto: CreateBitcoinTransactionDto) => {
  if (+dto.amount + 1300 + NETWORK_FEE > BALANCE) {
    throw new ApiException(
      "Bad Request",
      400,
      JSON.stringify({ message: "not enough funds for the transaction" }),
      {},
      null,
    );
  }
  return { fee: String(NETWORK_FEE), bridgingFee: "1000", operationFee: "300" };
};

const amounts = () => getFee.mock.calls.map(([dto]) => dto.amount);

afterEach(() => vi.resetAllMocks());

describe("fees of a Bitcoin deposit", () => {
  it("are estimated for the amount, with the key of the sender", async () => {
    getFee.mockImplementation(answer);
    await expect(estimate("0.001")).resolves.toMatchObject({
      userWalletFeeDfm: "700",
      bridgeTxFeeDfm: "1000",
      operationFeeDfm: "300",
      walletFeeError: undefined,
    });
    expect(getFee.mock.calls[0][0]).toMatchObject({
      amount: "100000",
      senderPublicKey: "02ab",
    });
  });

  it.each([
    ["no amount", "", ["426265"]],
    ["more than the balance", "0.009", ["900000", "426265"]],
    ["no room for the network fee", "0.004487", ["448700", "426265"]],
  ])("are known for the Max button with %s", async (_, amount, asked) => {
    getFee.mockImplementation(answer);
    await expect(estimate(amount)).resolves.toMatchObject({
      userWalletFeeDfm: "700",
      walletFeeError: undefined,
    });
    expect(amounts()).toEqual(asked);
  });

  it("are not guessed when the amount should have been possible", async () => {
    getFee.mockRejectedValue(new TypeError("Failed to fetch"));
    const result = await estimate("0.001");
    expect(result.userWalletFeeDfm).toBeUndefined();
    expect(result.walletFeeError).toBeTruthy();
    expect(amounts()).toEqual(["100000"]);
  });
});

describe("fees of a payout to Bitcoin", () => {
  it("are the minimum, without an error, until there is an amount", async () => {
    await expect(
      estimateBridgeFees({
        settings,
        srcChain: "nexus",
        dstChain: "bitcoin",
        senderAddress: "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9",
        destinationAddress: SENDER,
        amountDisplay: "",
        tokenID: 21,
        currencyID: 1,
        currencyBalanceDfm: "1234567890123456789",
      }),
    ).resolves.toMatchObject({ walletFeeError: undefined });
  });
});
