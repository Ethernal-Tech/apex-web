import { afterEach, describe, expect, it, vi } from "vitest";
import type { ISettingsState } from "@/lib/api/settings";
import { BridgingModeEnum } from "@/lib/bridging/mode";
import { validateBridgeAmount } from "@/lib/bridging/validate";
import { ChainEnum } from "@/swagger/apexBridgeApiService";

// Each chain's minimum is in its own units: 6 decimals on Tempo, 18 on Nexus.
const DEFAULT_MINS = {
  tempo: "2000000", // 2 USD
  nexus: "3000000000000000000", // 3 units
};
const minColCoins: Record<string, string> = { ...DEFAULT_MINS };
// internal 18-decimal max; "0" means no limit
const limits = { maxAmountAllowedToBridge: "0" };

vi.mock("@/lib/bridging/mode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bridging/mode")>()),
  getBridgingMode: () => ({
    bridgingMode: BridgingModeEnum.Skyline,
    settings: {
      bridgingSettings: {
        minColCoinsAllowedToBridge: minColCoins,
        maxAmountAllowedToBridge: limits.maxAmountAllowedToBridge,
        maxTokenAmountAllowedToBridge: "0",
        minUtxoChainValue: {},
        minValueToBridge: "0",
        directionConfig: {
          tempo: {
            destChain: { nexus: [{ srcTokenID: 1, dstTokenID: 2 }] },
            tokens: { 1: { chainSpecific: "lovelace" } },
          },
          nexus: {
            destChain: { tempo: [{ srcTokenID: 2, dstTokenID: 1 }] },
            tokens: { 2: { chainSpecific: "lovelace" } },
          },
        },
      },
    },
  }),
}));

const validate = (
  src: ChainEnum,
  dst: ChainEnum,
  amount: bigint,
  tokenID: number,
) => validateBridgeAmount({} as ISettingsState, src, dst, amount, tokenID);

describe("validateBridgeAmount on Tempo", () => {
  afterEach(() => {
    Object.assign(minColCoins, DEFAULT_MINS);
    limits.maxAmountAllowedToBridge = "0";
  });

  it("applies the larger minimum in the Tempo source's units", () => {
    // Nexus needs 3 units = 3_000_000 on Tempo, above Tempo's own 2 USD
    expect(validate(ChainEnum.Tempo, ChainEnum.Nexus, 2_999_999n, 1)).toMatch(
      /Amount too low. The minimum amount is 3 /,
    );
    expect(validate(ChainEnum.Tempo, ChainEnum.Nexus, 3_000_000n, 1)).toBe(
      undefined,
    );
  });

  it("scales Tempo's minimum up for an 18-decimal source", () => {
    minColCoins.tempo = "4000000"; // 4 USD, above Nexus's 3
    expect(
      validate(ChainEnum.Nexus, ChainEnum.Tempo, 3_999_999_999_999_999_999n, 2),
    ).toMatch(/Amount too low. The minimum amount is 4 /);
    expect(
      validate(ChainEnum.Nexus, ChainEnum.Tempo, 4_000_000_000_000_000_000n, 2),
    ).toBe(undefined);
  });

  it("compares a Tempo amount with the max in Tempo units", () => {
    limits.maxAmountAllowedToBridge = "5000000000000000000"; // 5 USD
    expect(validate(ChainEnum.Tempo, ChainEnum.Nexus, 5_000_001n, 1)).toMatch(
      /more than maximum allowed: 5 /,
    );
    expect(validate(ChainEnum.Tempo, ChainEnum.Nexus, 5_000_000n, 1)).toBe(
      undefined,
    );
  });
});
