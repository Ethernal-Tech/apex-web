/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  currencyDecimals,
  isCardanoChain,
  isEvmChain,
  isSolanaChain,
} from "@/lib/chains";
import type { ChainEnum } from "@/swagger/apexBridgeApiService";
import Web3 from "web3";
import type { Numbers } from "web3-types";

function fromWei(
  number: string | number | bigint,
  unit: string | number,
): string {
  const val = Web3.utils.fromWei(number as any, unit as any);
  return val.endsWith(".") ? val.slice(0, -1) : val;
}

function toWei(
  number: string | number | bigint,
  unit: string | number,
): string {
  return Web3.utils.toWei(number as any, unit as any);
}

const WEI_DECIMALS = 18;

/** Decimals of a chain the app bridges on, undefined for any other chain. */
const bridgeChainDecimals = (chain: string): number | undefined =>
  isEvmChain(chain) || isCardanoChain(chain) || isSolanaChain(chain)
    ? currencyDecimals(chain)
    : undefined;

/** Raw smallest-unit amount → human-readable display value. */
export function convertDfmToDisplay(
  dfm: string | number | undefined,
  chain: string,
): string {
  if (dfm === undefined || dfm === "") return "0";
  const raw = typeof dfm === "number" ? BigInt(dfm).toString(10) : dfm;

  const decimals = bridgeChainDecimals(chain);
  return decimals === undefined ? raw : fromWei(raw, decimals);
}

export const convertUtxoDfmToApex = (dfm: string | number): string =>
  fromWei(dfm, "lovelace");

export const convertEvmDfmToApex = (dfm: string | number): string =>
  fromWei(dfm, "ether");

export const convertWeiToDfm = (wei: Numbers): string => fromWei(wei, 12);

export const convertDfmToWei = (dfm: Numbers): string => toWei(dfm, 12);

export const convertLamportsToWei = (lamports: bigint | Numbers): string =>
  toWei(lamports, 9);

export const convertLamportsToDfm = (lamports: bigint | Numbers): string =>
  fromWei(lamports, 3);

/**
 * Internal 18-decimal amount → the chain's own units. Rounds down unless
 * `roundUp`, which a minimum needs so it never falls below itself.
 */
export const convertInternalToChainUnits = (
  amount: bigint,
  chain: string,
  roundUp = false,
): bigint => {
  const divisor = BigInt(10) ** BigInt(WEI_DECIMALS - currencyDecimals(chain));
  return roundUp ? (amount + divisor - BigInt(1)) / divisor : amount / divisor;
};

export const convertDfmToApex = (
  dfm: string | number,
  network: ChainEnum | string,
) => {
  if (typeof dfm === "number") dfm = BigInt(dfm).toString(10);

  const decimals = bridgeChainDecimals(network);
  return decimals === undefined ? dfm : fromWei(dfm, decimals);
};

export const convertApexToDfm = (
  apex: string | number,
  network: ChainEnum | string,
) => {
  if (typeof apex === "number") apex = apex.toString();

  const decimals = bridgeChainDecimals(network);
  return decimals === undefined ? apex : toWei(apex, decimals);
};

export const convertApexToWei = (apex: string | number): string => {
  if (typeof apex === "number") apex = apex.toString();
  return toWei(apex, "ether");
};

export function toFixedAmount(n: number | string, decimals: number): string {
  return (+n).toFixed(decimals);
}

/**
 * At most `maxDigits` digits, wherever the decimal point falls, so amounts stay
 * inside a fixed width column: 11583.664579 -> 11,583.664, 0.123456789 ->
 * 0.1234567. The integer part is never shortened, the decimals take whatever
 * room is left over, and trailing zeros go - 53602.000000 -> 53,602. Thousands
 * are separated with commas, which do not count against `maxDigits`.
 *
 * Decimals are cut rather than rounded, so what is shown is never more than what
 * was bridged.
 *
 * Past 9999999 not even the integer part fits, so only its first five digits
 * are kept with "..." after them: 1075201007.45 -> 10752... These get no
 * commas, "10,752..." would read as ten thousand.
 */
export function formatAmountDigits(
  value: number | string,
  maxDigits = 8,
): string {
  const text = String(value);
  const sign = text.startsWith("-") ? "-" : "";

  if (Math.abs(Number(text)) > 9999999) {
    // past 1e21 the digits sit in the mantissa, before the exponent, and there
    // are always more than five of them - 1e+24 -> 10000...
    const [mantissa, exponent] = text.split(/e/i);
    const digits = (exponent ? mantissa : mantissa.split(".")[0])
      .replace(/\D/g, "")
      .replace(/^0+/, "");
    const lead = exponent ? digits.padEnd(5, "0") : digits;
    return `${sign}${lead.slice(0, 5)}...`;
  }

  // exponential notation has no decimal point to count digits on, so expand it
  // first
  const decimal = /e/i.test(text) ? Number(text).toFixed(maxDigits) : text;

  const [whole, fraction = ""] = decimal.replace(/^[+-]/, "").split(".");
  // leading zeros are not digits worth spending the budget on, "0" itself is
  const spent = whole.replace(/^0+(?=\d)/, "").length;
  const trimmed = fraction
    .slice(0, Math.max(0, maxDigits - spent))
    .replace(/0+$/, "");

  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${grouped}${trimmed ? `.${trimmed}` : ""}`;
}

/** Full amount with thousands separated by commas: 1075201007.450000 -> 1,075,201,007.450000. */
export function formatAmountFull(value: string): string {
  const { whole, fraction } = formatBalanceParts(value);
  return fraction != null ? `${whole}.${fraction}` : whole;
}

export function toFixedFloor(n: number | string, decimals: number): string {
  const exp = Math.pow(10, decimals);
  return (Math.floor(+n * exp) / exp).toFixed(decimals);
}

export function minBigInt(...args: bigint[]): bigint {
  return args.reduce((min, val) => (val < min ? val : min));
}

export function formatBalanceParts(amount: string): {
  whole: string;
  fraction: string | null;
} {
  const [whole, fraction] = amount.split(".");
  return {
    whole: whole.replace(/\B(?=(\d{3})+(?!\d))/g, ","),
    fraction: fraction ?? null,
  };
}
