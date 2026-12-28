import {
	BridgingSettingsDirectionConfigDto,
	BridgingSettingsEcosystemTokenDto,
} from './settings.dto';
import { getSkylineEvmAddresses } from './gatewayAddresses.helper';
import { ChainEnum } from 'src/common/enum';
import { isBitcoinChain } from 'src/utils/chainUtils';

export const Lovelace = 'lovelace';
const BitcoinCurrency = 'btc';

/** True if `chainSpecific` is the name the settings give to the chain's own currency */
export const isChainCurrency = (
	chain: string,
	chainSpecific: string | undefined,
): boolean =>
	chainSpecific ===
	(isBitcoinChain(chain as ChainEnum) ? BitcoinCurrency : Lovelace);

export const getCurrencyIDFromDirectionConfig = (
	dirConfig: {
		[key: string]: BridgingSettingsDirectionConfigDto;
	},
	chain: string,
): number | undefined => {
	if (!dirConfig[chain] || !dirConfig[chain].tokens) {
		return;
	}

	const currencyID = Object.keys(dirConfig[chain].tokens).find((x: string) =>
		isChainCurrency(chain, dirConfig[chain].tokens[+x]?.chainSpecific),
	);

	return currencyID ? +currencyID : undefined;
};

export const getWrappedCurrencyIDFromDirectionConfig = (
	dirConfig: {
		[key: string]: BridgingSettingsDirectionConfigDto;
	},
	chain: string,
): number | undefined => {
	if (!dirConfig[chain] || !dirConfig[chain].tokens) {
		return;
	}

	const wrappedCurrencyID = Object.keys(dirConfig[chain].tokens).find(
		(x: string) => (dirConfig[chain].tokens[+x] || {}).isWrappedCurrency,
	);

	return wrappedCurrencyID ? +wrappedCurrencyID : undefined;
};

export const getDirectionTokenIDsFromDirectionConfig = (
	dirConfig: { [key: string]: BridgingSettingsDirectionConfigDto },
	srcChain: string,
	dstChain: string,
): number[] => {
	const sourceConfig = dirConfig[srcChain];

	if (!sourceConfig || !sourceConfig.destChain || !sourceConfig.tokens) {
		return [];
	}

	const destinationPairs = sourceConfig.destChain[dstChain];

	if (!destinationPairs) {
		return [];
	}

	return destinationPairs.map((pair) => pair.srcTokenID);
};

export function getTokenNameById(
	ecosystemTokens: BridgingSettingsEcosystemTokenDto[],
	id: number,
) {
	const token = ecosystemTokens.find((t) => t.id === id);

	return token ? token.name : null;
}

/**
 * Both addresses are resolved from the chain at startup, not configured - see
 * gatewayAddresses.helper.ts. An unresolved chain yields '' exactly as an
 * unconfigured one used to, so the callers' existing guards still hold.
 */
export function getSkylineGatewayAddress(srcChain: string): string {
	return getSkylineEvmAddresses()[srcChain]?.gateway ?? '';
}

export function getSkylineNativeTokenWalletAddress(srcChain: string): string {
	return getSkylineEvmAddresses()[srcChain]?.nativeTokenWallet ?? '';
}
