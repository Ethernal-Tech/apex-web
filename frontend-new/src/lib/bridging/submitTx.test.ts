import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BridgingEthTransactionResponseDto,
  ChainApexBridgeEnum,
  ChainEnum,
  CreateEthTransactionFullResponseDto,
  CreateTransactionDto,
  EthTransactionResponseDto,
} from "@/swagger/apexBridgeApiService";

// Tempo: base fee 6e8 with an outlier reward of 1.94e10 in the fee history.
const BASE_FEE = BigInt(600_000_000);
const OUTLIER_TIP = BigInt(19_400_000_000);

const wallet = vi.hoisted(() => ({
  checkWallet: vi.fn(() => true),
  getFeeHistory: vi.fn(),
  estimateGas: vi.fn(async () => BigInt(50_000)),
  callContract: vi.fn(),
  encodeCall: vi.fn(() => "0x"),
  submitTx: vi.fn(),
  getTransactionReceipt: vi.fn(),
}));

vi.mock("@/lib/wallet/evmWallet", () => ({ default: wallet }));

const { estimateTempoWalletFee, signAndSubmitEthTx } =
  await import("@/lib/bridging/submitTx");

// a PromiEvent-like value: awaitable, with on/off for the tx hash event
const submitted = (receipt: object) =>
  Object.assign(Promise.resolve(receipt), { on: vi.fn(), off: vi.fn() });

beforeEach(() => {
  vi.clearAllMocks();
  wallet.getFeeHistory.mockResolvedValue({
    baseFeePerGas: [BASE_FEE, BASE_FEE],
    reward: [[OUTLIER_TIP], [BigInt(1)]],
  });
  wallet.submitTx.mockImplementation(() =>
    submitted({ status: BigInt(1), transactionHash: "0xabc" }),
  );
});

describe("estimateTempoWalletFee", () => {
  it("uses a 1 wei tip despite outlier rewards and 300k gas per tx", async () => {
    // maxFee = 2 * 6e8 + 1; 3 txs * 300k gas; attodollars -> 6 decimals, up
    const maxFee = BASE_FEE * BigInt(2) + BigInt(1);
    const atto = BigInt(900_000) * maxFee;
    const expected =
      (atto + BigInt(10) ** BigInt(12) - BigInt(1)) / BigInt(10) ** BigInt(12);

    await expect(estimateTempoWalletFee(ChainEnum.Tempo, 3)).resolves.toBe(
      expected,
    );
  });
});

describe("signAndSubmitEthTx on Tempo", () => {
  const values = {
    senderAddress: "0x0000000000000000000000000000000000000001",
    originChain: ChainApexBridgeEnum.Tempo,
    destinationChain: ChainApexBridgeEnum.Nexus,
    destinationAddress: "0x0000000000000000000000000000000000000002",
    amount: "5000000",
    tokenID: 1,
  } as CreateTransactionDto;

  const response = (tokenAmount: string) =>
    ({
      approvalTxs: [
        new EthTransactionResponseDto({
          from: values.senderAddress,
          to: "0x00000000000000000000000000000000000000c3",
          value: "0",
          data: "0x",
        }),
      ],
      bridgingTx: new BridgingEthTransactionResponseDto({
        ethTx: new EthTransactionResponseDto({
          from: values.senderAddress,
          to: "0x00000000000000000000000000000000000000a1",
          value: "0",
          data: "0x",
        }),
        bridgingFee: "1000000",
        operationFee: "200000",
        tokenAmount,
        tokenID: tokenAmount === "0" ? 1 : 2,
      }),
    }) as unknown as CreateEthTransactionFullResponseDto;

  beforeEach(() => {
    // the account's fee token preference can pay, so no setup tx is needed
    wallet.callContract.mockImplementation(
      async (_abi: unknown, _address: string, method: string) =>
        method === "userTokens"
          ? "0x20c0000000000000000000000000000000000001"
          : BigInt(10) ** BigInt(12),
    );
  });

  it("records fees plus the amount for currency bridging, not the zero value", async () => {
    const pending = await signAndSubmitEthTx(values, response("0"), vi.fn());

    expect(pending.tx.amount).toBe(String(1_000_000 + 200_000 + 5_000_000));
    expect(pending.tx.nativeTokenAmount).toBe("0");
  });

  it("records only the fees when bridging a token", async () => {
    const pending = await signAndSubmitEthTx(
      { ...values, tokenID: 2 } as CreateTransactionDto,
      response("5000000"),
      vi.fn(),
    );

    expect(pending.tx.amount).toBe(String(1_000_000 + 200_000));
    expect(pending.tx.nativeTokenAmount).toBe("5000000");
  });

  it("submits each tx with a 1 wei tip", async () => {
    await signAndSubmitEthTx(values, response("0"), vi.fn());

    const tips = wallet.submitTx.mock.calls.map(
      ([tx]) => (tx as { maxPriorityFeePerGas: bigint }).maxPriorityFeePerGas,
    );
    expect(tips).toEqual([BigInt(1), BigInt(1)]);
  });
});
