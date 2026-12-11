import { ChainEnum } from "@/swagger/apexBridgeApiService";

/**
 * Tempo protocol addresses. They are fixed by the chain itself, not by the
 * bridge deployment - the bridge's currency token comes from settings.
 */

/** Precompile that keeps each account's fee token preference. */
export const TEMPO_FEE_MANAGER_ADDRESS =
  "0xfeEC000000000000000000000000000000000000";

/**
 * Tokens the node falls back to, in order, when an account has no fee token
 * preference (pathUSD, then OUSD). Both addresses were checked on Moderato,
 * where each token paid a fee as the fallback.
 */
export const TEMPO_FALLBACK_FEE_TOKENS = [
  "0x20c0000000000000000000000000000000000000",
  "0x20c0000000000000000000006a37da5c996874be",
] as const;

/** Tempo fee tokens are USD stablecoins with 6 decimals. */
export const TEMPO_FEE_TOKEN_DECIMALS = 6;

/**
 * True for a chain that has no native coin: the bridge currency is an ERC20
 * pulled by the Gateway and gas is paid in a fee token (Tempo).
 */
export const hasCurrencyToken = (chain: string): boolean =>
  chain === ChainEnum.Tempo;
