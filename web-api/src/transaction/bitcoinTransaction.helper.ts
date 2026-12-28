import {
	BadGatewayException,
	BadRequestException,
	HttpException,
	Logger,
} from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { BridgingModeEnum, ChainEnum } from 'src/common/enum';
import { getUrlAndApiKey } from 'src/utils/generalUtils';
import {
	BitcoinTransactionFeeResponseDto,
	CreateBitcoinTransactionDto,
	CreateBitcoinTransactionFullResponseDto,
	ErrorResponseDto,
	SubmitBitcoinTransactionDto,
	SubmitBitcoinTransactionResponseDto,
} from './transaction.dto';

const REQUEST_TIMEOUT_MS = 30_000;

// Bitcoin is a chain of the skyline bridge only
const postToCardanoApi = async <T>(
	path: string,
	body: object,
	// thrown if cardano-api did not answer, or not with 400
	Failure: new (
		response: string | object,
	) => HttpException = BadRequestException,
): Promise<T> => {
	const { url, apiKey } = getUrlAndApiKey(BridgingModeEnum.Skyline, false);
	const endpointUrl = `${url.replace(/\/$/, '')}/api/${path}`;

	Logger.debug(`axios.post: ${endpointUrl}`);

	try {
		const response = await axios.post<T>(endpointUrl, body, {
			headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
			timeout: REQUEST_TIMEOUT_MS,
		});

		return response.data;
	} catch (error) {
		if (error instanceof AxiosError && error.response) {
			const Refusal =
				error.response.status === 400 ? BadRequestException : Failure;
			throw new Refusal(error.response.data as ErrorResponseDto);
		}

		throw new Failure(
			error instanceof Error ? error.message : `Failed to call ${path}`,
		);
	}
};

const toCardanoApiRequest = (dto: CreateBitcoinTransactionDto) => ({
	senderAddr: dto.senderAddress,
	senderPublicKey: dto.senderPublicKey,
	sourceChainId: dto.originChain,
	destinationChainId: dto.destinationChain,
	transactions: [
		{
			addr: dto.destinationAddress,
			amount: +dto.amount,
			tokenID: dto.tokenID,
		},
	],
	bridgingFee: dto.bridgingFee ? +dto.bridgingFee : undefined,
	operationFee: dto.operationFee ? +dto.operationFee : undefined,
	skipUtxos: dto.skipUtxos,
});

export const createBitcoinBridgingTx = (dto: CreateBitcoinTransactionDto) =>
	postToCardanoApi<CreateBitcoinTransactionFullResponseDto>(
		'CardanoTx/CreateBitcoinBridgingTx',
		toCardanoApiRequest(dto),
	);

export const getBitcoinBridgingTxFee = (dto: CreateBitcoinTransactionDto) =>
	postToCardanoApi<BitcoinTransactionFeeResponseDto>(
		'CardanoTx/GetBitcoinBridgingTxFee',
		toCardanoApiRequest(dto),
	);

/**
 * Answers 400 only if cardano-api refused the transaction. After a timeout or any other failure it may
 * have been broadcast, which 502 tells the caller: a new deposit could then be a second one.
 */
export const submitBitcoinTx = (dto: SubmitBitcoinTransactionDto) =>
	postToCardanoApi<SubmitBitcoinTransactionResponseDto>(
		'Bitcoin/SubmitTx',
		{ chainId: ChainEnum.Bitcoin, psbt: dto.psbt },
		BadGatewayException,
	);
