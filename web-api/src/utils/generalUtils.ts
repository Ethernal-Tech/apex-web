import { Logger } from '@nestjs/common';
import { BridgingModeEnum, ChainEnum } from 'src/common/enum';
import Web3 from 'web3';
import { Numbers } from 'web3-types';
import { EtherUnits } from 'web3-utils';
import { isCardanoChain, isEvmChain, isSolanaChain } from './chainUtils';
import { getAppConfig } from 'src/appConfig/appConfig';

const DEFAULT_RETRY_DELAY_MS = 1000;

export const wait = async (durationMs: number) =>
	new Promise((res) => setTimeout(res, durationMs));

export const retryForever = async <T>(
	callback: () => Promise<T> | T,
	retryDelayMs: number = DEFAULT_RETRY_DELAY_MS,
): Promise<T> => {
	// eslint-disable-next-line no-constant-condition
	while (true) {
		try {
			return await callback();
		} catch (e) {
			Logger.error(`Error while retryForever: ${e}`, e.stack);

			await wait(retryDelayMs);
		}
	}
};

export const retry = async <T>(
	callback: () => Promise<T> | T,
	tryCount: number,
	retryDelayMs: number = DEFAULT_RETRY_DELAY_MS,
): Promise<T> => {
	for (let i = 0; i < tryCount; ++i) {
		try {
			return await callback();
		} catch (e) {
			Logger.error(`Error while retry: ${e}`, e.stack);

			await wait(retryDelayMs);
		}
	}

	throw new Error(`failed to execute callback. tryCount: ${tryCount}`);
};

export const fromWei = (number: Numbers, unit: EtherUnits | number): string => {
	const val = Web3.utils.fromWei(number, unit);
	return val.endsWith('.') ? val.slice(0, -1) : val;
};

export const toWei = (number: Numbers, unit: EtherUnits | number): string => {
	const val = Web3.utils.toWei(number, unit);
	return val.endsWith('.') ? val.slice(0, -1) : val;
};

export const convertDfmToApex = (dfm: string | number): string => {
	return fromWei(dfm, 'lovelace');
};

export const convertApexToDfm = (apex: string | number): string => {
	return toWei(apex, 'lovelace');
};

export const convertWeiToApex = (wei: string | number): string => {
	return fromWei(wei, 'ether');
};

export const convertApexToWei = (apex: string | number): string => {
	return toWei(apex, 'ether');
};

export const convertWeiToDfm = (wei: Numbers): string => {
	return fromWei(wei, 12);
};

export const convertDfmToWei = (dfm: Numbers): string => {
	return toWei(dfm, 12);
};

// 1 lamport = 10^9 wei (9 decimals vs 18 decimals).
export const convertWeiToLamports = (wei: bigint | Numbers): string => {
	return fromWei(wei, 9);
};

export const convertLamportsToWei = (lamports: bigint | Numbers): string => {
	return toWei(lamports, 9);
};

/**
 * Any chain's smallest unit -> DFM (6 decimals), the unit every amount the API
 * serves is expressed in. Integer arithmetic, truncating: 18 decimals divides
 * by 1e12, 9 (lamports) by 1e3, 6 is identity.
 *
 * Not `convertWeiToDfmByChain` below, which returns EVM amounts untouched and
 * yields a fractional string for Cardano.
 */
export const rawToDfm = (raw: bigint, decimals: number): string => {
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) {
		throw new Error(`unsupported token decimals: ${decimals}`);
	}

	return decimals >= 6
		? (raw / BigInt(10) ** BigInt(decimals - 6)).toString()
		: (raw * BigInt(10) ** BigInt(6 - decimals)).toString();
};

/**
 * Chains whose bridge currency is an ERC-20 style token read off the gateway
 * rather than the chain's native coin. The one place that names them.
 */
export const hasCurrencyToken = (chain: ChainEnum): boolean =>
	chain === ChainEnum.Tempo;

/**
 * Decimals of a chain's currency as bridge transactions store it: lovelace
 * (6), lamports (9), a 6-decimal currency token, or wei (18). The one place
 * that knows them.
 */
export const currencyDecimals = (chain: ChainEnum): number => {
	if (isCardanoChain(chain) || hasCurrencyToken(chain)) {
		return 6;
	}
	if (isSolanaChain(chain)) {
		return 9;
	}
	return 18;
};

/**
 * A minimum amount in `from`'s currency unit expressed in `to`'s. It rounds up
 * when `to` has fewer decimals, so the result never falls below the minimum.
 */
export const rescaleMinAmount = (
	amount: bigint,
	from: ChainEnum,
	to: ChainEnum,
): bigint => {
	const shift = currencyDecimals(to) - currencyDecimals(from);
	if (shift >= 0) {
		return amount * BigInt(10) ** BigInt(shift);
	}

	const divisor = BigInt(10) ** BigInt(-shift);
	return (amount + divisor - BigInt(1)) / divisor;
};

// An EVM chain whose currency has 6 decimals is converted like Cardano's.
const isSixDecimalEvmChain = (chain: ChainEnum): boolean =>
	isEvmChain(chain) && currencyDecimals(chain) === 6;

export const convertWeiToDfmByChain = (wei: Numbers, chain: ChainEnum) => {
	if (isCardanoChain(chain) || isSixDecimalEvmChain(chain)) {
		return convertWeiToDfm(wei);
	} else if (isSolanaChain(chain)) {
		return convertWeiToLamports(wei);
	} else {
		return wei;
	}
};

export const convertDfmToWeiByChain = (dfm: Numbers, chain: ChainEnum) => {
	if (isCardanoChain(chain) || isSixDecimalEvmChain(chain)) {
		return convertDfmToWei(dfm);
	} else if (isSolanaChain(chain)) {
		return convertLamportsToWei(dfm);
	} else {
		return dfm;
	}
};

export type urlAndApiKey = { url: string; apiKey: string };

export const getUrlAndApiKey = (
	bridgingMode: BridgingModeEnum | undefined,
	isOracle: boolean,
): urlAndApiKey => {
	let url: string | undefined;
	let apiKey: string | undefined;

	const appConfig = getAppConfig();

	switch (bridgingMode) {
		case BridgingModeEnum.Reactor:
			url = isOracle
				? appConfig.oracleReactorUrl
				: appConfig.cardanoReactorApiUrl;
			apiKey = isOracle
				? process.env.ORACLE_REACTOR_API_KEY
				: process.env.CARDANO_API_REACTOR_API_KEY;
			break;
		case BridgingModeEnum.Skyline:
			url = isOracle
				? appConfig.oracleSkylineUrl
				: appConfig.cardanoSkylineApiUrl;
			apiKey = isOracle
				? process.env.ORACLE_SKYLINE_API_KEY
				: process.env.CARDANO_API_SKYLINE_API_KEY;
			break;
	}

	return {
		url: url!,
		apiKey: apiKey || 'test_api_key',
	};
};

/**
 * A raw stored amount (or a SUM of them) in a unit with `decimals` decimals ->
 * DFM (6 decimals), rounded up so a non-zero amount never shows as zero.
 *
 * The caller names the decimals: a chain alone does not fix them, an SPL token
 * is stored in its own mint's units.
 */
export const amountToBigInt = (
	amountStr: string | null | undefined,
	decimals: number,
): bigint => {
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) {
		throw new Error(`unsupported token decimals: ${decimals}`);
	}

	const raw = BigInt(amountStr || '0');
	if (decimals <= 6) {
		return raw * BigInt(10) ** BigInt(6 - decimals);
	}

	const divisor = BigInt(10) ** BigInt(decimals - 6);
	const whole = raw / divisor;
	return raw % divisor === BigInt(0) ? whole : whole + BigInt(1);
};
