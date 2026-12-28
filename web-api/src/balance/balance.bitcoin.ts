import { BadRequestException, Logger } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { ErrorResponseDto } from 'src/transaction/transaction.dto';

type CardanoApiBitcoinBalanceResponse = {
	chain: string;
	address: string;
	/** Confirmed balance, the only one that can be bridged */
	amount: string;
	pendingAmount: string;
};

/**
 * Proxies to cardano-api `GET /api/Bitcoin/GetBalance`, which reads through the
 * chain's rate-limited REST API client and caches per address. In satoshis.
 */
export async function fetchBitcoinAddressBalance(
	baseUrl: string,
	apiKey: string | undefined,
	chain: string,
	address: string,
	timeoutMs: number,
): Promise<{ amount: string; pendingAmount: string }> {
	const endpointUrl =
		`${baseUrl.replace(/\/$/, '')}/api/Bitcoin/GetBalance` +
		`?chainId=${encodeURIComponent(chain)}` +
		`&address=${encodeURIComponent(address)}`;

	Logger.debug(`axios.get: ${endpointUrl}`);

	try {
		const { data } = await axios.get<CardanoApiBitcoinBalanceResponse>(
			endpointUrl,
			{
				headers: { 'X-API-KEY': apiKey, Accept: 'application/json' },
				timeout: timeoutMs,
			},
		);

		Logger.debug(`axios.response: ${JSON.stringify(data)}`);

		return {
			amount: data.amount ?? '0',
			pendingAmount: data.pendingAmount ?? '0',
		};
	} catch (error) {
		if (error instanceof AxiosError && error.response) {
			throw new BadRequestException(error.response.data as ErrorResponseDto);
		}

		throw new BadRequestException(
			error instanceof Error
				? error.message
				: 'Failed to fetch Bitcoin address balance',
		);
	}
}
