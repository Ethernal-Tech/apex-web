import { Logger } from '@nestjs/common';
import axios from 'axios';
import {
	BridgingModeEnum,
	ChainEnum,
	TransactionStatusEnum,
} from 'src/common/enum';
import { isBitcoinChain } from 'src/utils/chainUtils';
import { getUrlAndApiKey } from 'src/utils/generalUtils';
import { BridgeTransaction } from './bridgeTransaction.entity';

// the transaction page waits for this, and shows the transfer without it too
const REQUEST_TIMEOUT_MS = 5_000;

export const isWaitingForBitcoinConfirmations = (
	entity: BridgeTransaction,
): boolean =>
	isBitcoinChain(entity.originChain) &&
	(entity.status === TransactionStatusEnum.Pending ||
		entity.status === TransactionStatusEnum.DiscoveredOnSource);

/**
 * Proxies to cardano-api `GET /api/Bitcoin/GetTxConfirmations`, which reads
 * through the chain's rate-limited REST API client and caches per transaction.
 * Returns undefined when the number is not known.
 */
export const getBitcoinTxConfirmations = async (
	chain: ChainEnum,
	txHash: string,
): Promise<number | undefined> => {
	const { url, apiKey } = getUrlAndApiKey(BridgingModeEnum.Skyline, false);
	const endpointUrl =
		`${url.replace(/\/$/, '')}/api/Bitcoin/GetTxConfirmations` +
		`?chainId=${encodeURIComponent(chain)}` +
		`&txHash=${encodeURIComponent(txHash)}`;

	try {
		const { data } = await axios.get<{ confirmations: number }>(endpointUrl, {
			headers: { 'X-API-KEY': apiKey, Accept: 'application/json' },
			timeout: REQUEST_TIMEOUT_MS,
		});

		return data.confirmations;
	} catch (error) {
		Logger.warn(
			`failed to get confirmations of ${chain} ${txHash}: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	}
};
