import { describe, expect, it } from "vitest";
import { formatPendingAmount } from "@/lib/amount";
import type { ISettingsState } from "@/lib/api/settings";
import { getBitcoinConfirmations } from "@/lib/bridging/bitcoinConfirmations";
import {
  BridgeTransactionDto,
  ChainEnum,
  TransactionStatusEnum,
} from "@/swagger/apexBridgeApiService";

const settings = {
  settingsPerMode: {
    skyline: {
      bridgingSettings: { bitcoinConfirmationBlockCount: { bitcoin: 6 } },
    },
  },
} as unknown as ISettingsState;

const tx = (fields: Partial<BridgeTransactionDto> = {}) =>
  BridgeTransactionDto.fromJS({
    id: 1,
    originChain: ChainEnum.Bitcoin,
    status: TransactionStatusEnum.Pending,
    ...fields,
  });

describe("getBitcoinConfirmations", () => {
  it.each([
    [0, "Waiting for the first Bitcoin block", 0],
    [3, "Confirmations 3/6", 50],
    [6, "Confirmations 6/6", 100],
    // the bridge can be some blocks late
    [8, "Confirmations 6/6", 100],
    [undefined, "Waiting for Bitcoin confirmations", undefined],
  ])("%s confirmations", (sourceConfirmations, title, progress) => {
    const result = getBitcoinConfirmations(
      tx({ sourceConfirmations }),
      settings,
    );

    expect(result).toMatchObject({ title });
    expect(result?.progress).toBe(progress);
  });

  it("tells when the bridge takes over", () => {
    expect(
      getBitcoinConfirmations(tx({ sourceConfirmations: 6 }), settings)
        ?.description,
    ).toBe("Confirmed, the bridge is processing your transfer.");
  });

  it("waits for the first block while the tx isn't recorded", () => {
    expect(getBitcoinConfirmations(tx({ id: 0 }), settings)?.title).toBe(
      "Waiting for the first Bitcoin block",
    );
  });

  it("is only for transfers from Bitcoin the bridge hasn't taken over", () => {
    for (const other of [
      undefined,
      tx({ originChain: ChainEnum.Vector }),
      tx({ status: TransactionStatusEnum.SubmittedToBridge }),
      tx({ status: TransactionStatusEnum.InvalidRequest }),
    ]) {
      expect(getBitcoinConfirmations(other, settings)).toBeUndefined();
    }
  });
});

describe("formatPendingAmount", () => {
  it("shows satoshis as BTC and nothing when none are pending", () => {
    expect(formatPendingAmount("210066", ChainEnum.Bitcoin)).toBe("0.00210066");
    expect(formatPendingAmount("0", ChainEnum.Bitcoin)).toBeUndefined();
    expect(formatPendingAmount(undefined, ChainEnum.Vector)).toBeUndefined();
  });
});
