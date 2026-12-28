import { describe, expect, it } from "vitest";
import { parseBitcoinAddress } from "@/lib/wallet/bitcoinAddress";

const dust = (address: string, isMainnet: boolean) =>
  parseBitcoinAddress(address, isMainnet)?.dustLimit;

describe("parseBitcoinAddress", () => {
  // address, dust limit, mainnet; from BIP-173, BIP-350 and the Bitcoin wiki
  it.each([
    ["1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2", 546, true],
    ["3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy", 540, true],
    ["bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", 294, true],
    ["BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4", 294, true],
    [
      "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0",
      330,
      true,
    ],
    ["mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn", 546, false],
    ["2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc", 540, false],
    ["tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", 294, false],
    [
      "tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7",
      330,
      false,
    ],
    ["bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080", 294, false],
  ])("accepts %s on its own network only", (address, limit, isMainnet) => {
    expect(dust(address, isMainnet)).toBe(BigInt(limit));
    expect(dust(address, !isMainnet)).toBeUndefined();
  });

  it.each([
    ["an empty string", ""],
    ["an EVM address", "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9"],
    ["a wrong bech32 checksum", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5"],
    ["a wrong base58 checksum", "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3"],
    [
      "taproot with the bech32 checksum",
      "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd",
    ],
    [
      "version 0 with the bech32m checksum",
      "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh",
    ],
    ["a later witness version", "bc1sw50qgdz25j"],
    ["mixed case", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3T4"],
  ])("rejects %s", (_, address) => {
    expect(parseBitcoinAddress(address, true)).toBeUndefined();
  });
});
