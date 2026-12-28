import {
  convertDfmToApex,
  convertEvmDfmToApex,
  transferDecimals,
  weiPerChainUnit,
} from "@/lib/amount";
import { isBitcoinChain } from "@/lib/chains";
import { parseBitcoinAddress } from "@/lib/wallet/bitcoinAddress";
import type { BridgingSettingsDto } from "@/swagger/apexBridgeApiService";

type Limits = Pick<
  BridgingSettingsDto,
  | "minChainFeeForBridging"
  | "minOperationFee"
  | "minColCoinsAllowedToBridge"
  | "maxAmountAllowedToBridge"
  | "maxTokenAmountAllowedToBridge"
  | "bitcoinMaxAmountAllowedToBridgeSats"
>;

const ZERO = BigInt(0);

export const isBitcoinTransfer = (srcChain: string, dstChain: string) =>
  isBitcoinChain(srcChain) || isBitcoinChain(dstChain);

/**
 * Highest amount of a transfer in wei, "0" for no limit. A transfer from or to
 * Bitcoin has a limit of its own, and the limits of a deposit from Bitcoin apply
 * to everything it pays, fees included.
 */
export function getMaxAllowedToBridge(
  settings: Limits | undefined,
  srcChain: string,
  dstChain: string,
  isCurrency: boolean,
): string {
  const general =
    (isCurrency
      ? settings?.maxAmountAllowedToBridge
      : settings?.maxTokenAmountAllowedToBridge) || "0";
  if (!settings || !isBitcoinTransfer(srcChain, dstChain)) return general;

  const bitcoin = isBitcoinChain(srcChain) ? srcChain : dstChain;
  const maxSats = settings.bitcoinMaxAmountAllowedToBridgeSats?.[bitcoin] ?? 0;
  const limits = [
    BigInt(general),
    BigInt(maxSats) * weiPerChainUnit(bitcoin),
  ].filter((limit) => limit > ZERO);
  if (limits.length === 0) return "0";

  const max = limits.reduce((a, b) => (a < b ? a : b));
  if (!isBitcoinChain(srcChain)) return max.toString(10);

  const fees =
    BigInt(settings.minChainFeeForBridging?.[srcChain] || "0") +
    BigInt(settings.minOperationFee?.[srcChain] || "0");
  return (max - fees * weiPerChainUnit(srcChain)).toString(10);
}

/** Checks an amount, in the source chain's unit, of a transfer from or to Bitcoin. */
export function validateBitcoinTransferAmount(
  settings: Limits,
  srcChain: string,
  dstChain: string,
  amount: bigint,
  isCurrency: boolean,
  label: string,
): string | undefined {
  const amountWei = amount * weiPerChainUnit(srcChain);
  const display = (wei: bigint) => convertEvmDfmToApex(wei.toString(10));

  const [minSrc, minDst] = [srcChain, dstChain].map(
    (chain) =>
      BigInt(settings.minColCoinsAllowedToBridge?.[chain] || "0") *
      weiPerChainUnit(chain),
  );
  const min = minSrc > minDst ? minSrc : minDst;
  if (amountWei < min) {
    return `Amount too low. The minimum amount is ${display(min)} ${label}`;
  }

  const max = BigInt(
    getMaxAllowedToBridge(settings, srcChain, dstChain, isCurrency),
  );
  if (max !== ZERO && amountWei > max) {
    return `Amount more than maximum allowed: ${display(max > ZERO ? max : ZERO)} ${label}`;
  }

  // the rest would be lost (from Bitcoin) or the request refunded (to Bitcoin)
  if (amountWei % weiPerChainUnit(dstChain) !== ZERO) {
    return `Amount can have at most ${transferDecimals(srcChain, dstChain)} decimals`;
  }
}

/** Nodes do not relay a payment below the dust limit of its address. */
export function validateBitcoinPayoutDust(
  srcChain: string,
  address: string,
  amount: bigint,
  isMainnet: boolean,
): string | undefined {
  const dustLimit = parseBitcoinAddress(address, isMainnet)?.dustLimit;
  const sats =
    (amount * weiPerChainUnit(srcChain)) / weiPerChainUnit("bitcoin");
  if (dustLimit !== undefined && sats < dustLimit) {
    return `Amount too low. This address can not receive less than ${convertDfmToApex(dustLimit.toString(10), "bitcoin")} BTC`;
  }
}
