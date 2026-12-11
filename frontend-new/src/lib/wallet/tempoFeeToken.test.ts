import { describe, expect, it } from "vitest";
import { TEMPO_FALLBACK_FEE_TOKENS } from "@/lib/tempo";
import {
  resolveTempoFeeToken,
  tempoRequiredFee,
  type TempoFeeTokenReads,
} from "@/lib/wallet/tempoFeeToken";

const USER = "0x00000000000000000000000000000000000000aa";
const ZERO = "0x0000000000000000000000000000000000000000";
const ALPHA_USD = "0x20c0000000000000000000000000000000000001";
const [PATH_USD, OUSD] = TEMPO_FALLBACK_FEE_TOKENS;

const reads = (
  preference: string,
  balances: Record<string, bigint>,
): TempoFeeTokenReads => ({
  userTokens: async () => preference,
  balanceOf: async (token) => balances[token] ?? 0n,
});

describe("tempoRequiredFee", () => {
  it("converts attodollars to 6-decimal units, rounding up", () => {
    expect(tempoRequiredFee(21_000n, 20_000_000_000n)).toBe(420n);
    expect(tempoRequiredFee(1n, 1n)).toBe(1n);
    expect(tempoRequiredFee(1_000_000n, 1_000_000n)).toBe(1n);
    expect(tempoRequiredFee(0n, 1n)).toBe(0n);
  });
});

describe("resolveTempoFeeToken", () => {
  it("uses the preference when it can pay", async () => {
    const result = await resolveTempoFeeToken(
      reads(ALPHA_USD, { [ALPHA_USD]: 500n }),
      USER,
      481n,
    );
    expect(result).toEqual({ kind: "ok", token: ALPHA_USD, requiredFee: 481n });
  });

  it("does not fall back when the preference is too low", async () => {
    const result = await resolveTempoFeeToken(
      reads(ALPHA_USD, { [ALPHA_USD]: 64n, [PATH_USD]: 1_000_000n }),
      USER,
      121n,
    );
    expect(result).toEqual({
      kind: "insufficient",
      token: ALPHA_USD,
      balance: 64n,
      requiredFee: 121n,
    });
  });

  it("falls back to pathUSD without a preference", async () => {
    const result = await resolveTempoFeeToken(
      reads(ZERO, { [PATH_USD]: 500n, [OUSD]: 500n }),
      USER,
      481n,
    );
    expect(result).toEqual({ kind: "ok", token: PATH_USD, requiredFee: 481n });
  });

  it("falls back to OUSD when pathUSD cannot pay", async () => {
    const result = await resolveTempoFeeToken(
      reads(ZERO, { [PATH_USD]: 100n, [OUSD]: 500n }),
      USER,
      481n,
    );
    expect(result).toEqual({ kind: "ok", token: OUSD, requiredFee: 481n });
  });

  it("asks to set a fee token when nothing can pay", async () => {
    const result = await resolveTempoFeeToken(
      reads(ZERO, { [ALPHA_USD]: 5_000_000n }),
      USER,
      481n,
    );
    expect(result).toEqual({ kind: "needsSetUserToken", requiredFee: 481n });
  });
});
