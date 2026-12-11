import { describe, expect, it } from "vitest";
import { calculateMaxAmountCurrency } from "@/lib/bridging/maxAmount";

const CURRENCY = 1;

// The max allowed comes from settings as an internal 18-decimal amount.
const maxFor = (chain: string, balance: string, maxAllowedWei: string) =>
  calculateMaxAmountCurrency(
    { [CURRENCY]: balance },
    CURRENCY,
    CURRENCY,
    maxAllowedWei,
    chain,
    0,
    "100", // wallet fee
    "1000", // bridge fee
    "10", // operation fee
  );

describe("calculateMaxAmountCurrency", () => {
  it("scales the max allowed to Tempo's 6 decimals", () => {
    // 5 USD allowed, 10 USD held
    const max = maxFor("tempo", "10000000", "5000000000000000000");
    expect(max.maxByAllowed).toBe(5_000_000n);
    expect(max.maxByBalance).toBe(10_000_000n - 100n - 1000n - 10n);
  });

  it("keeps an 18-decimal EVM max as is", () => {
    const max = maxFor("nexus", "10000000000000000000", "5000000000000000000");
    expect(max.maxByAllowed).toBe(5_000_000_000_000_000_000n);
  });

  it("scales a Cardano max to 6 decimals, dropping any remainder", () => {
    expect(
      maxFor("cardano", "10000000", "5000000000000000000").maxByAllowed,
    ).toBe(5_000_000n);
    expect(
      maxFor("cardano", "10000000", "5000000000000000001").maxByAllowed,
    ).toBe(5_000_000n);
  });

  it("treats a zero max as no limit", () => {
    const max = maxFor("tempo", "10000000", "0");
    expect(max.maxByAllowed).toBe(10_000_000n);
  });
});
