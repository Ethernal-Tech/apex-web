import { describe, expect, it } from "vitest";
import {
  convertApexToDfm,
  convertDfmToApex,
  convertDfmToDisplay,
  displayDecimals,
  transferDecimals,
} from "@/lib/amount";
import type { ISettingsState } from "@/lib/api/settings";
import { bitcoinFeeProbeAmount } from "@/lib/bridging/estimateFees";
import { getMaxAllowedToBridge } from "@/lib/bridging/bitcoinAmount";
import { resolveBridgeMaxAmounts } from "@/lib/bridging/maxAmount";
import { BridgingModeEnum, isLZBridging } from "@/lib/bridging/mode";
import { validateSubmitTxInputs } from "@/lib/bridging/validate";
import { getCurrencyID } from "@/lib/tokens";
import { ChainEnum } from "@/swagger/apexBridgeApiService";

const PRIME = "addr_test1vq6zkfat4rlmj2nd2sylpjjg5qhcg9mk92wykaw4m2dp2rqneafvl";
const EVM = "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9";
const P2WPKH = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";

const BTC = 20;
const WRAPPED = 21;

const token = (chainSpecific: string, isWrappedCurrency = false) => ({
  chainSpecific,
  isWrappedCurrency,
  lockUnlock: true,
});
const toBitcoin = [{ srcTokenID: WRAPPED, dstTokenID: BTC }];
const fromBitcoin = [{ srcTokenID: BTC, dstTokenID: WRAPPED }];

const directionConfig = {
  bitcoin: {
    destChain: {
      prime: fromBitcoin,
      nexus: fromBitcoin,
      solana: fromBitcoin,
    },
    tokens: { [BTC]: token("btc") },
  },
  prime: {
    destChain: { bitcoin: toBitcoin },
    tokens: { 1: token("lovelace"), [WRAPPED]: token("btc", true) },
  },
  nexus: {
    destChain: { bitcoin: toBitcoin },
    tokens: { 1: token("lovelace"), [WRAPPED]: token("0x01", true) },
  },
  solana: {
    destChain: { bitcoin: toBitcoin },
    tokens: { 2: token("lovelace"), [WRAPPED]: token("mint", true) },
  },
};

const bridgingSettings = {
  minChainFeeForBridging: { bitcoin: "2000" },
  minOperationFee: { bitcoin: "500" },
  minColCoinsAllowedToBridge: {
    bitcoin: "100",
    prime: "20", // 2000 sats
    nexus: "1000000000000", // 100 sats
    solana: "1000", // 100 sats
  },
  maxAmountAllowedToBridge: "0",
  maxTokenAmountAllowedToBridge: "0",
  bitcoinMaxAmountAllowedToBridgeSats: { bitcoin: 100_000_000 },
  directionConfig,
};

const settings = {
  settingsPerMode: { skyline: { bridgingSettings } },
  directionConfig,
} as unknown as ISettingsState;

const validate = (
  src: ChainEnum,
  dst: ChainEnum,
  address: string,
  amount: string,
) =>
  validateSubmitTxInputs(
    settings,
    src,
    dst,
    address,
    amount,
    src === ChainEnum.Bitcoin ? BTC : WRAPPED,
  );

describe("Bitcoin units", () => {
  it("converts satoshis", () => {
    expect(convertApexToDfm("1.23456789", "bitcoin")).toBe("123456789");
    expect(convertDfmToApex("1", "bitcoin")).toBe("0.00000001");
    expect(convertDfmToDisplay("100000000", "bitcoin")).toBe("1");
  });

  it("shows every satoshi, and lets a transfer have only paid out decimals", () => {
    expect(displayDecimals("bitcoin")).toBe(8);
    expect(displayDecimals("prime")).toBe(6);
    expect(transferDecimals("bitcoin", "nexus")).toBe(8);
    expect(transferDecimals("bitcoin", "prime")).toBe(6);
    expect(transferDecimals("nexus", "bitcoin")).toBe(8);
    expect(transferDecimals("nexus", "prime")).toBe(6);
  });

  it("finds the currency by the name of the chain", () => {
    expect(getCurrencyID(settings, "bitcoin")).toBe(BTC);
    // a token that is only called like the currency of Bitcoin
    expect(getCurrencyID(settings, "prime")).toBe(1);
  });

  it("is a chain of the bridge, not of LayerZero", () => {
    expect(isLZBridging(ChainEnum.Bitcoin, ChainEnum.Nexus)).toBe(false);
  });
});

describe("deposits from Bitcoin", () => {
  it.each([
    ["the minimum of the destination", PRIME, ChainEnum.Prime, "2000"],
    ["the minimum of an EVM chain", EVM, ChainEnum.Nexus, "100"],
    ["an odd satoshi to an EVM chain", EVM, ChainEnum.Nexus, "12345"],
    ["the maximum less the fees", EVM, ChainEnum.Nexus, "99997500"],
  ])("accepts %s", (_, address, dst, amount) => {
    expect(validate(ChainEnum.Bitcoin, dst, address, amount)).toBeUndefined();
  });

  it.each([
    [
      "less than the minimum",
      PRIME,
      ChainEnum.Prime,
      "1900",
      /minimum amount is 0\.00002 /,
    ],
    [
      "satoshis that Cardano can not represent",
      PRIME,
      ChainEnum.Prime,
      "12345",
      /at most 6 decimals/,
    ],
    [
      "more than the maximum with fees",
      EVM,
      ChainEnum.Nexus,
      "99997501",
      /maximum allowed: 0\.999975 /,
    ],
    ["a wrong address", P2WPKH, ChainEnum.Nexus, "5000", /Invalid/],
  ])("refuses %s", (_, address, dst, amount, error) => {
    expect(validate(ChainEnum.Bitcoin, dst, address, amount)).toMatch(error);
  });
});

describe("payouts to Bitcoin", () => {
  it.each([
    ["Cardano", ChainEnum.Prime, "20"],
    ["EVM", ChainEnum.Nexus, "3000000000000"],
    ["Solana", ChainEnum.Solana, "3000"],
  ])("accepts an amount from %s", (_, src, amount) => {
    expect(validate(src, ChainEnum.Bitcoin, P2WPKH, amount)).toBeUndefined();
  });

  it.each([
    ["dust", ChainEnum.Nexus, "2930000000000", /less than 0\.00000294 BTC/],
    [
      "a fraction of a satoshi",
      ChainEnum.Nexus,
      "3000000000001",
      /at most 8 decimals/,
    ],
    [
      "a fraction of a satoshi from Solana",
      ChainEnum.Solana,
      "3001",
      /at most 8 decimals/,
    ],
    [
      "more than the maximum",
      ChainEnum.Prime,
      "1000001",
      /maximum allowed: 1 /,
    ],
  ])("refuses %s", (_, src, amount, error) => {
    expect(validate(src, ChainEnum.Bitcoin, P2WPKH, amount)).toMatch(error);
  });

  it("refuses an address of another network", () => {
    expect(
      validate(
        ChainEnum.Prime,
        ChainEnum.Bitcoin,
        "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        "5000",
      ),
    ).toBe("Invalid destination address");
  });
});

describe("maximum amount", () => {
  it("takes the lower of the general limit and the one of Bitcoin", () => {
    const max = (general: string, sats: number) =>
      getMaxAllowedToBridge(
        {
          ...bridgingSettings,
          maxTokenAmountAllowedToBridge: general,
          bitcoinMaxAmountAllowedToBridgeSats: { bitcoin: sats },
        },
        "nexus",
        "bitcoin",
        false,
      );
    expect(max("0", 5)).toBe("50000000000");
    expect(max("40000000000", 5)).toBe("40000000000");
    expect(max("40000000000", 0)).toBe("40000000000");
    expect(max("0", 0)).toBe("0");
  });

  it("does not change transfers between other chains", () => {
    expect(
      getMaxAllowedToBridge(
        { ...bridgingSettings, maxAmountAllowedToBridge: "7" },
        "prime",
        "nexus",
        true,
      ),
    ).toBe("7");
  });

  it("leaves the network, bridging and operation fee of a deposit in the wallet", () => {
    const resolve = (balance: string) =>
      resolveBridgeMaxAmounts({
        bridgingMode: BridgingModeEnum.Skyline,
        totalBalance: { [BTC]: balance },
        sourceTokenID: BTC,
        currencyID: BTC,
        chain: "bitcoin",
        maxAmountAllowedToBridge: getMaxAllowedToBridge(
          bridgingSettings as never,
          "bitcoin",
          "prime",
          true,
        ),
        maxTokenAmountAllowedToBridge: "0",
        changeMinUtxo: 1_000_000,
        userWalletFeeDfm: "300",
        bridgeTxFeeDfm: "2000",
        operationFeeDfm: "500",
      }).maxSendable;

    expect(resolve("1000000")).toBe(BigInt(997_200));
    expect(resolve("300000000")).toBe(BigInt(99_997_500));
  });

  it("estimates the fee for nearly the whole balance", () => {
    const probe = (dst: string, spendable: number) =>
      bitcoinFeeProbeAmount(settings, "bitcoin", dst, BTC, BigInt(spendable));
    expect(probe("nexus", 12_345)).toBe("11727");
    expect(probe("prime", 12_345)).toBe("11700");
    expect(probe("nexus", 900_000_000)).toBe("99997500");
  });
});
