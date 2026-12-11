import { describe, expect, it } from "vitest";
import {
  convertApexToDfm,
  convertDfmToApex,
  convertDfmToDisplay,
  convertInternalToChainUnits,
} from "@/lib/amount";
import { currencyDecimals } from "@/lib/chains";

describe("currencyDecimals", () => {
  it("knows each chain family", () => {
    expect(currencyDecimals("tempo")).toBe(6);
    expect(currencyDecimals("cardano")).toBe(6);
    expect(currencyDecimals("prime")).toBe(6);
    expect(currencyDecimals("solana")).toBe(9);
    expect(currencyDecimals("nexus")).toBe(18);
    expect(currencyDecimals("polygon")).toBe(18);
  });
});

describe("amount conversions", () => {
  it("uses 6 decimals on Tempo", () => {
    expect(convertApexToDfm("1.5", "tempo")).toBe("1500000");
    expect(convertDfmToApex("1500000", "tempo")).toBe("1.5");
    expect(convertDfmToDisplay("2500000", "tempo")).toBe("2.5");
  });

  it("keeps 18 decimals on other EVM chains", () => {
    expect(convertApexToDfm("1.5", "nexus")).toBe("1500000000000000000");
    expect(convertDfmToApex("1500000000000000000", "polygon")).toBe("1.5");
  });

  it("keeps Cardano and Solana units", () => {
    expect(convertApexToDfm("1.5", "cardano")).toBe("1500000");
    expect(convertApexToDfm("1.5", "solana")).toBe("1500000000");
    expect(convertDfmToDisplay("1500000000", "solana")).toBe("1.5");
  });

  it("leaves an amount on an unknown chain as is", () => {
    expect(convertApexToDfm("7", "unknown")).toBe("7");
    expect(convertDfmToApex("7", "unknown")).toBe("7");
  });

  it("scales internal 18-decimal amounts to each chain", () => {
    expect(convertInternalToChainUnits(3_000_000_000_000n, "tempo")).toBe(3n);
    expect(convertInternalToChainUnits(3_000_000_000_000n, "cardano")).toBe(3n);
    expect(convertInternalToChainUnits(3_000_000_000n, "solana")).toBe(3n);
    expect(convertInternalToChainUnits(3_000_000_000_000n, "nexus")).toBe(
      3_000_000_000_000n,
    );
  });

  it("rounds down, or up for a minimum", () => {
    expect(convertInternalToChainUnits(2_500_000_000_001n, "tempo")).toBe(2n);
    expect(convertInternalToChainUnits(2_000_000_000_001n, "tempo", true)).toBe(
      3n,
    );
    expect(convertInternalToChainUnits(2_000_000_000_000n, "tempo", true)).toBe(
      2n,
    );
    expect(convertInternalToChainUnits(7n, "nexus", true)).toBe(7n);
  });
});
