import type { SettingsResponse } from "@/lib/api/settings";
import { BridgingModeEnum } from "@/lib/bridging/mode";
import { isBitcoinChain } from "@/lib/chains";
import {
  TransactionStatusEnum,
  type BridgeTransactionDto,
} from "@/swagger/apexBridgeApiService";

export type BitcoinConfirmations = {
  title: string;
  description: string;
  /** 0-100, undefined while the number of confirmations isn't known */
  progress?: number;
};

/**
 * What a transfer from Bitcoin waits for before the bridge takes it over,
 * undefined for any other transfer and after that. The number of confirmations
 * can go down when the chain reorganizes.
 */
export function getBitcoinConfirmations(
  tx: BridgeTransactionDto | undefined,
  settings: SettingsResponse | undefined,
): BitcoinConfirmations | undefined {
  if (
    !tx ||
    !isBitcoinChain(tx.originChain) ||
    (tx.status !== TransactionStatusEnum.Pending &&
      tx.status !== TransactionStatusEnum.DiscoveredOnSource)
  ) {
    return undefined;
  }

  const required =
    settings?.settingsPerMode[BridgingModeEnum.Skyline]?.bridgingSettings
      .bitcoinConfirmationBlockCount?.[tx.originChain];
  if (!required) return undefined;

  const description = `The bridge takes over after ${required} Bitcoin blocks, usually about an hour.`;
  // a tx that web-api hasn't recorded yet (id 0) was sent moments ago
  const confirmations = tx.sourceConfirmations ?? (tx.id ? undefined : 0);

  if (confirmations === undefined) {
    return { title: "Waiting for Bitcoin confirmations", description };
  }
  if (confirmations === 0) {
    return {
      title: "Waiting for the first Bitcoin block",
      description,
      progress: 0,
    };
  }
  if (confirmations < required) {
    return {
      title: `Confirmations ${confirmations}/${required}`,
      description,
      progress: (confirmations / required) * 100,
    };
  }

  return {
    title: `Confirmations ${required}/${required}`,
    description: "Confirmed, the bridge is processing your transfer.",
    progress: 100,
  };
}
