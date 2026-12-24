import { BadRequestException, Logger } from '@nestjs/common';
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
const postToCardanoApi = async <T>(path: string, body: object): Promise<T> => {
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
			throw new BadRequestException(error.response.data as ErrorResponseDto);
		}

		throw new BadRequestException(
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

export const submitBitcoinTx = (dto: SubmitBitcoinTransactionDto) =>
	postToCardanoApi<SubmitBitcoinTransactionResponseDto>('Bitcoin/SubmitTx', {
		chainId: ChainEnum.Bitcoin,
		psbt: dto.psbt,
	});
