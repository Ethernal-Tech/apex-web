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

import { TEMPO_FEE_MANAGER_ADDRESS } from "@/lib/tempo";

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

const USER = "0x0000000000000000000000000000000000000001";
const CURRENCY_TOKEN = "0x20c0000000000000000000000000000000000001";
const OTHER_TOKEN = "0x20c0000000000000000000000000000000000002";
const ZERO = "0x0000000000000000000000000000000000000000";

// preference and token balances by address, as read through callContract
const mockFeeToken = (preference: string, balances: Record<string, bigint>) =>
  wallet.callContract.mockImplementation(
    async (_abi: unknown, address: string, method: string, args: string[]) =>
      method === "userTokens"
        ? preference
        : (balances[address.toLowerCase()] ?? BigInt(0)),
  );

describe("estimateTempoWalletFee", () => {
  // maxFee = 2 * 6e8 + 1; attodollars -> 6 decimals, rounded up
  const maxFee = BASE_FEE * BigInt(2) + BigInt(1);
  const feeFor = (gas: number) => {
    const atto = BigInt(gas) * maxFee;
    return (
      (atto + BigInt(10) ** BigInt(12) - BigInt(1)) / BigInt(10) ** BigInt(12)
    );
  };

  it("uses a 1 wei tip despite outlier rewards and 300k gas per tx", async () => {
    mockFeeToken(CURRENCY_TOKEN, {
      [CURRENCY_TOKEN]: BigInt(10) ** BigInt(12),
    });

    // 1 approval + the bridging tx
    await expect(
      estimateTempoWalletFee(ChainEnum.Tempo, USER, CURRENCY_TOKEN, 1),
    ).resolves.toEqual({ fee: feeFor(600_000), paidInCurrency: true });
  });

  it("counts the setUserToken tx only when it is needed", async () => {
    mockFeeToken(ZERO, {});

    await expect(
      estimateTempoWalletFee(ChainEnum.Tempo, USER, CURRENCY_TOKEN, 1),
    ).resolves.toEqual({ fee: feeFor(900_000), paidInCurrency: true });
  });

  it("reports a fee token other than the currency token", async () => {
    mockFeeToken(OTHER_TOKEN, { [OTHER_TOKEN]: BigInt(10) ** BigInt(12) });

    const { paidInCurrency } = await estimateTempoWalletFee(
      ChainEnum.Tempo,
      USER,
      CURRENCY_TOKEN,
      0,
    );
    expect(paidInCurrency).toBe(false);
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

  describe("fee token pre-check", () => {
    const sentTargets = () =>
      wallet.submitTx.mock.calls.map(([tx]) => (tx as { to: string }).to);

    it("throws and sends nothing when the preferred fee token cannot pay", async () => {
      mockFeeToken(OTHER_TOKEN, {});

      await expect(
        signAndSubmitEthTx(values, response("0"), vi.fn(), CURRENCY_TOKEN),
      ).rejects.toThrow(/cannot pay the network fee/);
      expect(wallet.submitTx).not.toHaveBeenCalled();
    });

    it("sets the fee token with a fixed gas limit, then approves and withdraws", async () => {
      mockFeeToken(ZERO, {});
      const updateLoadingState = vi.fn();

      await signAndSubmitEthTx(
        values,
        response("0"),
        updateLoadingState,
        CURRENCY_TOKEN,
      );

      expect(wallet.encodeCall).toHaveBeenCalledWith(
        expect.anything(),
        TEMPO_FEE_MANAGER_ADDRESS,
        "setUserToken",
        [CURRENCY_TOKEN],
      );
      expect(sentTargets()).toEqual([
        TEMPO_FEE_MANAGER_ADDRESS,
        "0x00000000000000000000000000000000000000c3",
        "0x00000000000000000000000000000000000000a1",
      ]);
      expect(wallet.submitTx.mock.calls[0][0]).toMatchObject({
        gas: BigInt(300_000),
      });
      expect(wallet.estimateGas).toHaveBeenCalledTimes(2);
      expect(updateLoadingState).toHaveBeenCalledWith({
        content: expect.stringContaining("network fee token"),
      });
    });

    it("throws and sends nothing else when setUserToken fails", async () => {
      mockFeeToken(ZERO, {});
      wallet.submitTx.mockImplementationOnce(() =>
        submitted({ status: BigInt(0), transactionHash: "0xdead" }),
      );

      await expect(
        signAndSubmitEthTx(values, response("0"), vi.fn(), CURRENCY_TOKEN),
      ).rejects.toThrow(/Setting the network fee token has failed/);
      expect(wallet.submitTx).toHaveBeenCalledTimes(1);
    });

    it("throws without a currency token to set", async () => {
      mockFeeToken(ZERO, {});

      await expect(
        signAndSubmitEthTx(values, response("0"), vi.fn(), undefined),
      ).rejects.toThrow(/bridge currency token is unknown/);
      expect(wallet.submitTx).not.toHaveBeenCalled();
    });
  });
});
