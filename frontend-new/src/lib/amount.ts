/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  isBitcoinChain,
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

/** Raw smallest-unit amount → human-readable display value. */
export function convertDfmToDisplay(
  dfm: string | number | undefined,
  chain: string,
): string {
  if (dfm === undefined || dfm === "") return "0";
  const raw = typeof dfm === "number" ? BigInt(dfm).toString(10) : dfm;

  if (isEvmChain(chain)) return fromWei(raw, "ether");
  if (isCardanoChain(chain)) return fromWei(raw, "lovelace");
  if (isSolanaChain(chain)) return fromWei(raw, 9);
  if (isBitcoinChain(chain)) return convertSatsToBtc(raw);
  return raw;
}

/** Pending part of a balance for display, undefined when there is none. */
export function formatPendingAmount(
  pendingAmount: string | undefined,
  chain: string,
): string | undefined {
  if (!pendingAmount || BigInt(pendingAmount) === BigInt(0)) return undefined;

  return toFixedAmount(
    convertDfmToDisplay(pendingAmount, chain),
    displayDecimals(chain),
  );
}

export const convertUtxoDfmToApex = (dfm: string | number): string =>
  fromWei(dfm, "lovelace");

const convertApexToUtxoDfm = (apex: string | number): string =>
  toWei(apex, "lovelace");

export const convertEvmDfmToApex = (dfm: string | number): string =>
  fromWei(dfm, "ether");

const convertApexToEvmDfm = (apex: string | number): string =>
  toWei(apex, "ether");

export const convertSolanaDfmToApex = (dfm: string | number): string =>
  fromWei(dfm, 9);

export const convertApexToSolanaDfm = (apex: string | number): string =>
  toWei(apex, 9);

export const convertSatsToBtc = (sats: string | number): string =>
  fromWei(sats, 8);

const convertBtcToSats = (btc: string | number): string => toWei(btc, 8);

export const convertWeiToDfm = (wei: Numbers): string => fromWei(wei, 12);

export const convertDfmToWei = (dfm: Numbers): string => toWei(dfm, 12);

export const convertWeiToLamports = (wei: bigint | Numbers): string =>
  fromWei(wei, 9);

export const convertLamportsToWei = (lamports: bigint | Numbers): string =>
  toWei(lamports, 9);

export const convertLamportsToDfm = (lamports: bigint | Numbers): string =>
  fromWei(lamports, 3);

export const convertWeiToDfmByChain = (
  wei: Numbers,
  chain: ChainEnum | string,
) => {
  if (isCardanoChain(chain)) return convertWeiToDfm(wei);
  if (isSolanaChain(chain)) return convertWeiToLamports(wei);
  if (isBitcoinChain(chain)) return fromWei(wei, 10);
  return wei;
};

export const convertDfmToApex = (
  dfm: string | number,
  network: ChainEnum | string,
) => {
  if (typeof dfm === "number") dfm = BigInt(dfm).toString(10);

  if (isEvmChain(network)) return convertEvmDfmToApex(dfm);
  if (isCardanoChain(network)) return convertUtxoDfmToApex(dfm);
  if (isSolanaChain(network)) return convertSolanaDfmToApex(dfm);
  if (isBitcoinChain(network)) return convertSatsToBtc(dfm);
  return dfm;
};

export const convertApexToDfm = (
  apex: string | number,
  network: ChainEnum | string,
) => {
  if (typeof apex === "number") apex = apex.toString();

  if (isEvmChain(network)) return convertApexToEvmDfm(apex);
  if (isCardanoChain(network)) return convertApexToUtxoDfm(apex);
  if (isSolanaChain(network)) return convertApexToSolanaDfm(apex);
  if (isBitcoinChain(network)) return convertBtcToSats(apex);
  return apex;
};

export const convertApexToWei = (apex: string | number): string => {
  if (typeof apex === "number") apex = apex.toString();
  return toWei(apex, "ether");
};

/** Decimals of the amounts a chain can hold. */
function chainDecimals(chain: string): number {
  if (isCardanoChain(chain)) return 6;
  if (isBitcoinChain(chain)) return 8;
  if (isSolanaChain(chain)) return 9;
  return 18;
}

/** Wei (18 decimals) in the smallest unit of a chain. */
export const weiPerChainUnit = (chain: string): bigint =>
  BigInt(10) ** BigInt(18 - chainDecimals(chain));

/**
 * Decimals to show an amount on this chain with. Six are enough for every token
 * but bitcoin, where the sixth decimal is already worth a fee.
 */
export const displayDecimals = (chain: string | undefined): number =>
  chain && isBitcoinChain(chain) ? 8 : 6;

/**
 * Decimals the amount of a transfer between two chains can have: a transfer from
 * or to Bitcoin pays out exactly what both of its chains can represent.
 */
export const transferDecimals = (srcChain: string, dstChain: string): number =>
  isBitcoinChain(srcChain) || isBitcoinChain(dstChain)
    ? Math.min(chainDecimals(srcChain), chainDecimals(dstChain))
    : 6;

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
  // cut as text: 0.0045 * 1e8 is 449999.99999999994
  const [, whole, fraction = ""] = /^(\d+)(?:\.(\d*))?$/.exec(`${n}`) ?? [];
  if (whole !== undefined && decimals > 0) {
    return `${whole}.${fraction.slice(0, decimals).padEnd(decimals, "0")}`;
  }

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
