import { TEMPO_FALLBACK_FEE_TOKENS } from "@/lib/tempo";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// Tempo charges gas in 18-decimal "attodollars"; fee tokens have 6 decimals.
const ATTO_PER_FEE_TOKEN_UNIT = 10n ** 12n;

export type TempoFeeTokenReads = {
  /** FeeManager.userTokens(user): the account's preference, zero address when unset. */
  userTokens: (user: string) => Promise<string>;
  /** Fee token balance of the user, in the token's 6-decimal units. */
  balanceOf: (token: string, user: string) => Promise<bigint>;
};

export type TempoFeeTokenResult =
  /** The node will charge `token`, which can pay `requiredFee`. */
  | { kind: "ok"; token: string; requiredFee: bigint }
  /**
   * A preference is set but cannot pay; the node does not fall back, so the
   * user has to top it up.
   */
  | {
      kind: "insufficient";
      token: string;
      balance: bigint;
      requiredFee: bigint;
    }
  /** No preference and no fallback token can pay: set one before bridging. */
  | { kind: "needsSetUserToken"; requiredFee: bigint };

/**
 * Network fee in fee-token units for `gas` at `maxFeePerGas`, rounded up -
 * the amount the node reserves before it accepts the transaction.
 */
export const tempoRequiredFee = (gas: bigint, maxFeePerGas: bigint): bigint => {
  const atto = gas * maxFeePerGas;
  return (atto + ATTO_PER_FEE_TOKEN_UNIT - 1n) / ATTO_PER_FEE_TOKEN_UNIT;
};

/**
 * Finds the token Tempo will charge the user's next transaction in, following
 * the node's rules: a set preference is final; without one the node tries
 * pathUSD, then OUSD.
 */
export const resolveTempoFeeToken = async (
  reads: TempoFeeTokenReads,
  user: string,
  requiredFee: bigint,
): Promise<TempoFeeTokenResult> => {
  const preferred = await reads.userTokens(user);

  if (preferred && preferred.toLowerCase() !== ZERO_ADDRESS) {
    const balance = await reads.balanceOf(preferred, user);
    return balance >= requiredFee
      ? { kind: "ok", token: preferred, requiredFee }
      : { kind: "insufficient", token: preferred, balance, requiredFee };
  }

  for (const token of TEMPO_FALLBACK_FEE_TOKENS) {
    if ((await reads.balanceOf(token, user)) >= requiredFee) {
      return { kind: "ok", token, requiredFee };
    }
  }

  return { kind: "needsSetUserToken", requiredFee };
};
