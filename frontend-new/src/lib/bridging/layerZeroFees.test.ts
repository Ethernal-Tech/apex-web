import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ISettingsState } from "@/lib/api/settings";
import { estimateBridgeFees } from "@/lib/bridging/estimateFees";
import { resolveBridgeMaxAmounts } from "@/lib/bridging/maxAmount";
import { BridgingModeEnum } from "@/lib/bridging/mode";
import {
  estimateEthTxFee,
  getLayerZeroTransferResponse,
} from "@/lib/bridging/submitTx";

vi.mock("@/lib/bridging/submitTx", () => ({
  estimateEthTxFee: vi.fn(),
  getLayerZeroTransferResponse: vi.fn(),
}));
vi.mock("@/lib/wallet/cardanoWallet", () => ({ default: {} }));
vi.mock("@/lib/wallet/solWallet", () => ({ default: {} }));
vi.mock("@/lib/wallet/errors", () => ({
  captureException: vi.fn(),
  captureAndThrowError: vi.fn(),
}));

const CURRENCY = 1;
const TOKEN = 2;
const APEX = BigInt("1000000000000000000");
const LZ_FEE = BigInt("105638882010000000000");
const BALANCE = BigInt(500) * APEX;

const quote = (amount: bigint, value: bigint) =>
  vi.mocked(getLayerZeroTransferResponse).mockResolvedValue({
    metadata: { properties: { amount: amount.toString() } },
    transactionData: {
      populatedTransaction: { to: "0x1", data: "0x", value: value.toString() },
    },
  } as never);

const estimate = (amountDisplay: string, tokenID = CURRENCY) =>
  estimateBridgeFees({
    settings: {
      settingsPerMode: {},
      layerZeroChains: {},
    } as unknown as ISettingsState,
    srcChain: "nexus",
    dstChain: "base",
    senderAddress: "0x000000000000000000000000000000000000dEaD",
    destinationAddress: "0x000000000000000000000000000000000000dEaD",
    amountDisplay,
    tokenID,
    currencyID: CURRENCY,
    currencyBalanceDfm: BALANCE.toString(),
  });

const maxFor = (
  bridgeTxFeeDfm: string,
  userWalletFeeDfm = "0",
  sourceTokenID = CURRENCY,
) =>
  resolveBridgeMaxAmounts({
    bridgingMode: BridgingModeEnum.LayerZero,
    totalBalance: { [CURRENCY]: BALANCE.toString(), [TOKEN]: "777" },
    sourceTokenID,
    currencyID: CURRENCY,
    chain: "nexus",
    maxAmountAllowedToBridge: "0",
    maxTokenAmountAllowedToBridge: "0",
    changeMinUtxo: 0,
    userWalletFeeDfm,
    bridgeTxFeeDfm,
    operationFeeDfm: "0",
  });

describe("LayerZero fees", () => {
  beforeEach(() => {
    vi.mocked(estimateEthTxFee).mockReset().mockResolvedValue(BigInt(1000));
  });

  it("takes value - amount as the fee when bridging the currency", async () => {
    quote(APEX, APEX + LZ_FEE);
    const fees = await estimate("1");
    expect(fees.bridgeTxFeeDfm).toBe(LZ_FEE.toString());
    expect(fees.userWalletFeeDfm).toBe("1000");
  });

  it("takes the whole value as the fee when bridging a token", async () => {
    quote(APEX, LZ_FEE);
    expect((await estimate("1", TOKEN)).bridgeTxFeeDfm).toBe(LZ_FEE.toString());
  });

  it("keeps the fee when the gas estimate fails, so the balance check works", async () => {
    quote(BALANCE, BALANCE + LZ_FEE);
    vi.mocked(estimateEthTxFee).mockRejectedValue(
      new Error("insufficient funds for gas * price + value"),
    );
    const fees = await estimate("500");
    expect(fees.bridgeTxFeeDfm).toBe(LZ_FEE.toString());
    expect(fees.userWalletFeeDfm).toBeUndefined();
    expect(fees.walletFeeError).toBe(
      "Insufficient balance to cover the amount and network fee.",
    );
    const { maxAmounts } = maxFor(fees.bridgeTxFeeDfm);
    expect(BALANCE > maxAmounts.maxByBalance).toBe(true);
  });

  it("keeps the fee but hides the error of the dummy pre-estimate", async () => {
    quote(BigInt(1), BigInt(1) + LZ_FEE);
    vi.mocked(estimateEthTxFee).mockRejectedValue(new Error("boom"));
    const fees = await estimate("");
    expect(fees.bridgeTxFeeDfm).toBe(LZ_FEE.toString());
    expect(fees.walletFeeError).toBeUndefined();
  });

  it("offers a max that still fits after the fee drifts up", () => {
    const { maxSendable } = maxFor(LZ_FEE.toString(), "1000");
    const drifted = BigInt("105653034582082653752");
    expect(maxSendable + drifted + BigInt(1000) <= BALANCE).toBe(true);
  });

  it("does not take the fee buffer from a token max", () => {
    expect(maxFor(LZ_FEE.toString(), "0", TOKEN).maxSendable).toBe(BigInt(777));
  });
});
