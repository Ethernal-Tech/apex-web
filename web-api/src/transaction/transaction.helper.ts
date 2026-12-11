import { BridgingModeEnum, ChainEnum } from 'src/common/enum';
import {
	CreateCardanoTransactionResponseDto,
	ErrorResponseDto,
	CreateTransactionDto,
	CardanoTransactionFeeResponseDto,
	CreateEthTransactionFullResponseDto,
	EthTransactionResponseDto,
	CreateSolanaTransactionFullResponseDto,
} from './transaction.dto';
import axios, { AxiosError } from 'axios';
import {
	BadRequestException,
	InternalServerErrorException,
	Logger,
} from '@nestjs/common';
import web3, { Web3 } from 'web3';
import { isAddress } from 'web3-validator';
import {
	isCardanoChain,
	isEvmChain,
	isSolanaChain,
	toNumChainID,
} from 'src/utils/chainUtils';
import {
	erc20ABI,
	reactorGatewayABI,
	skylineGatewayABI,
} from './nexusBridgingContract.abi';
import {
	BridgingSettingsDto,
	BridgingSettingsTokenDto,
} from 'src/settings/settings.dto';
import {
	convertDfmToWei,
	convertDfmToWeiByChain,
	getUrlAndApiKey,
	hasCurrencyToken,
	rescaleMinAmount,
} from 'src/utils/generalUtils';
import { Utxo } from 'src/blockchain/dto';
import { getAppConfig } from 'src/appConfig/appConfig';
import {
	getCurrencyIDFromDirectionConfig,
	getSkylineCurrencyTokenAddress,
	getSkylineGatewayAddress,
	getSkylineNativeTokenWalletAddress,
} from 'src/settings/utils';
import {
	ValidateCardanoAddress,
	ValidateEVMAddress,
	ValidateSolanaAddress,
} from 'src/utils/Address/addreses';

const prepareCreateCardanoBridgingTx = (
	dto: CreateTransactionDto,
	skipUtxos: Utxo[] | undefined,
) => ({
	senderAddr: dto.senderAddress,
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
	skipUtxos,
	utxoCacheKey: dto.utxoCacheKey,
});

const prepareCreateSolanaBridgingTx = (dto: CreateTransactionDto) => ({
	senderAddr: dto.senderAddress,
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
});

export const createCardanoBridgingTx = async (
	dto: CreateTransactionDto,
	skipUtxos: Utxo[] | undefined,
	bridgingMode: BridgingModeEnum,
): Promise<CreateCardanoTransactionResponseDto> => {
	const { url, apiKey } = getUrlAndApiKey(bridgingMode, false);
	const endpointUrl = url + `/api/CardanoTx/CreateBridgingTx`;

	const body = prepareCreateCardanoBridgingTx(dto, skipUtxos);

	try {
		Logger.debug(`axios.post: ${endpointUrl}, body: ${JSON.stringify(body)}`);
		const response = await axios.post(endpointUrl, body, {
			headers: {
				'X-API-KEY': apiKey,
				'Content-Type': 'application/json',
			},
		});

		Logger.debug(`axios.response: ${JSON.stringify(response.data)}`);

		return response.data as CreateCardanoTransactionResponseDto;
	} catch (error) {
		if (error instanceof AxiosError) {
			if (error.response) {
				throw new BadRequestException(error.response.data as ErrorResponseDto);
			}
		}

		throw new BadRequestException();
	}
};

export const getCardanoBridgingTxFee = async (
	dto: CreateTransactionDto,
	skipUtxos: Utxo[] | undefined,
	bridgingMode: BridgingModeEnum,
): Promise<CardanoTransactionFeeResponseDto> => {
	const { url, apiKey } = getUrlAndApiKey(bridgingMode, false);
	const endpointUrl = url + `/api/CardanoTx/GetBridgingTxFee`;

	const body = prepareCreateCardanoBridgingTx(dto, skipUtxos);

	try {
		Logger.debug(`axios.post: ${endpointUrl}, body: ${JSON.stringify(body)}`);
		const response = await axios.post(endpointUrl, body, {
			headers: {
				'X-API-KEY': apiKey,
				'Content-Type': 'application/json',
			},
		});

		Logger.debug(`axios.response: ${JSON.stringify(response.data)}`);

		return response.data as CardanoTransactionFeeResponseDto;
	} catch (error) {
		if (error instanceof AxiosError) {
			if (error.response) {
				throw new BadRequestException(error.response.data as ErrorResponseDto);
			}
		}

		throw new BadRequestException();
	}
};

export const createEthBridgingTx = (
	dto: CreateTransactionDto,
	bridgingMode: BridgingModeEnum,
	bridgingSettings: BridgingSettingsDto,
): CreateEthTransactionFullResponseDto => {
	const appConfig = getAppConfig();

	if (!isAddress(dto.senderAddress)) {
		throw new BadRequestException('Invalid sender address');
	}

	const srcCurrencyID = getCurrencyIDFromDirectionConfig(
		bridgingSettings.directionConfig,
		dto.originChain,
	);
	if (!srcCurrencyID) {
		throw new BadRequestException(
			`failed to find currencyID for chain: ${dto.originChain}`,
		);
	}

	const dstCurrencyID = getCurrencyIDFromDirectionConfig(
		bridgingSettings.directionConfig,
		dto.destinationChain,
	);
	if (!dstCurrencyID) {
		throw new BadRequestException(
			`failed to find currencyID for chain: ${dto.destinationChain}`,
		);
	}

	const tokenPair = (
		(bridgingSettings.directionConfig[dto.originChain] || { destChain: {} })
			.destChain[dto.destinationChain] || []
	).find((x) => x.srcTokenID === dto.tokenID)!;

	const isCurrencyBridging = dto.tokenID === srcCurrencyID;
	const isWrappedCurrencyBridging =
		!isCurrencyBridging && tokenPair.dstTokenID === dstCurrencyID;

	const destChain = dto.destinationChain as ChainEnum;
	const originChain = dto.originChain as ChainEnum;

	let minValue: bigint;
	if (isSolanaChain(destChain)) {
		minValue = rescaleMinAmount(
			BigInt(bridgingSettings.minColCoinsAllowedToBridge[dto.destinationChain]),
			destChain,
			originChain,
		); //TODO: check if this is correct
	} else if (isCardanoChain(destChain) && isWrappedCurrencyBridging) {
		minValue = rescaleMinAmount(
			BigInt(bridgingSettings.minUtxoChainValue[dto.destinationChain]),
			destChain,
			originChain,
		);
	} else if (
		isCardanoChain(destChain) &&
		isCurrencyBridging &&
		bridgingMode == BridgingModeEnum.Reactor
	) {
		minValue = BigInt(convertDfmToWei(bridgingSettings.minValueToBridge));
	} else {
		const minValueSrc = BigInt(
			bridgingSettings.minColCoinsAllowedToBridge[dto.originChain] || '0',
		);
		const minValueDst = rescaleMinAmount(
			BigInt(bridgingSettings.minColCoinsAllowedToBridge[destChain] || '0'),
			destChain,
			originChain,
		);

		minValue = minValueSrc > minValueDst ? minValueSrc : minValueDst;
	}

	const minValueToBridge = BigInt(minValue || '0');
	const amount = BigInt(dto.amount);

	if (amount < minValueToBridge) {
		throw new BadRequestException(
			`Amount: ${amount} less than minimum: ${minValueToBridge}`,
		);
	}

	if (isCardanoChain(destChain)) {
		ValidateCardanoAddress(
			destChain,
			dto.destinationAddress,
			appConfig.app.isMainnet,
		);
	} else if (isEvmChain(destChain)) {
		ValidateEVMAddress(dto.destinationAddress);
	} else if (isSolanaChain(destChain)) {
		ValidateSolanaAddress(dto.destinationAddress);
	} else {
		throw new BadRequestException(
			`Unsupported destination chain: ${dto.destinationChain}`,
		);
	}

	const minFee =
		bridgingMode === BridgingModeEnum.Reactor
			? convertDfmToWei(
					bridgingSettings.minChainFeeForBridging[dto.destinationChain],
				)
			: bridgingSettings.minChainFeeForBridging[dto.originChain];
	if (!minFee) {
		throw new InternalServerErrorException(
			`No minFee for chain: ${bridgingMode === BridgingModeEnum.Reactor ? dto.destinationChain : dto.originChain}`,
		);
	}
	const minBridgingFee = BigInt(minFee || '0');
	let bridgingFee = BigInt(dto.bridgingFee || '0');
	bridgingFee = bridgingFee < minBridgingFee ? minBridgingFee : bridgingFee;

	const minOperationFee = BigInt(
		bridgingSettings.minOperationFee[dto.originChain] || '0',
	);
	let operationFee = BigInt(dto.operationFee || '0');
	operationFee =
		operationFee < minOperationFee ? minOperationFee : operationFee;

	// The max amounts are internal 18-decimal values; the amount is in the
	// origin chain's units (6 decimals on Tempo, for the currency and its tokens).
	const amountInternal = BigInt(
		convertDfmToWeiByChain(dto.amount, dto.originChain).toString(),
	);

	if (isCurrencyBridging) {
		const maxAllowedToBridge = BigInt(
			bridgingSettings.maxAmountAllowedToBridge || '0',
		);

		if (
			maxAllowedToBridge !== BigInt(0) &&
			maxAllowedToBridge < amountInternal
		) {
			throw new BadRequestException(
				`Currency Amount: ${dto.amount} more than max allowed: ${maxAllowedToBridge}`,
			);
		}
	} else {
		const maxTokenAmountAllowedToBridge = BigInt(
			bridgingSettings.maxTokenAmountAllowedToBridge || '0',
		);

		if (
			maxTokenAmountAllowedToBridge !== BigInt(0) &&
			maxTokenAmountAllowedToBridge < amountInternal
		) {
			throw new BadRequestException(
				`Token Amount: ${dto.amount} more than max allowed: ${maxTokenAmountAllowedToBridge}`,
			);
		}
	}

	if (bridgingMode === BridgingModeEnum.Reactor) {
		return reactorEthBridgingTx(
			dto,
			BigInt(dto.amount) + bridgingFee,
			bridgingFee,
		);
	} else if (bridgingMode === BridgingModeEnum.Skyline) {
		let txValue = bridgingFee + operationFee;
		if (isCurrencyBridging) {
			txValue += BigInt(dto.amount);
		}

		const tokenInfo = (
			bridgingSettings.directionConfig[dto.originChain] || { tokens: {} }
		).tokens[dto.tokenID];
		if (!tokenInfo) {
			throw new BadRequestException(
				`token ${dto.tokenID} not defined for chain ${dto.originChain}`,
			);
		}

		return skylineEthBridgingTx(
			dto,
			tokenInfo,
			isCurrencyBridging,
			txValue,
			bridgingFee,
			operationFee,
		);
	} else {
		throw new BadRequestException(
			`unsupported bridging mode: ${bridgingMode} for createEthBridgingTx`,
		);
	}
};

export const createSolanaBridgingTx = async (
	dto: CreateTransactionDto,
	bridgingMode: BridgingModeEnum,
): Promise<CreateSolanaTransactionFullResponseDto> => {
	const { url, apiKey } = getUrlAndApiKey(bridgingMode, false);
	const endpointUrl = url + `/api/CardanoTx/CreateSolanaBridgingTx`;
	const body = prepareCreateSolanaBridgingTx(dto);

	try {
		Logger.debug(`axios.post: ${endpointUrl}, body: ${JSON.stringify(body)}`);
		const response = await axios.post(endpointUrl, body, {
			headers: {
				'X-API-KEY': apiKey,
				'Content-Type': 'application/json',
			},
		});

		Logger.debug(`axios.response: ${JSON.stringify(response.data)}`);

		return response.data as CreateSolanaTransactionFullResponseDto;
	} catch (error) {
		if (error instanceof AxiosError) {
			if (error.response) {
				throw new BadRequestException(error.response.data as ErrorResponseDto);
			}
		}

		throw new BadRequestException();
	}
};

const skylineEthBridgingTx = (
	dto: CreateTransactionDto,
	tokenInfo: BridgingSettingsTokenDto,
	isCurrencyBridging: boolean,
	value: bigint,
	bridgingFee: bigint,
	operationFee: bigint,
): CreateEthTransactionFullResponseDto => {
	const web3Obj = new Web3();

	const to = getSkylineGatewayAddress(dto.originChain);
	if (!to) {
		throw new BadRequestException('Empty to address');
	}

	const approve = (
		tokenAddress: string,
		spender: string,
		amount: bigint,
	): EthTransactionResponseDto => ({
		from: dto.senderAddress,
		to: tokenAddress,
		value: web3.utils.toHex(0),
		data: new web3Obj.eth.Contract(JSON.parse(erc20ABI), tokenAddress).methods
			.approve(spender, web3.utils.toHex(amount))
			.encodeABI(),
	});

	const approvalTxs: EthTransactionResponseDto[] = [];

	// Withdraw is not payable on a chain with a currency token: the gateway
	// pulls the fees and the currency amount from the sender instead.
	const originHasCurrencyToken = hasCurrencyToken(dto.originChain as ChainEnum);
	if (originHasCurrencyToken) {
		const currencyToken = getSkylineCurrencyTokenAddress(dto.originChain);
		if (!currencyToken) {
			throw new BadRequestException('Empty currency token address');
		}

		approvalTxs.push(approve(currencyToken, to, value));
	}

	if (!isCurrencyBridging && tokenInfo.lockUnlock) {
		approvalTxs.push(
			approve(
				tokenInfo.chainSpecific,
				getSkylineNativeTokenWalletAddress(dto.originChain),
				BigInt(dto.amount),
			),
		);
	}

	const contract = new web3Obj.eth.Contract(JSON.parse(skylineGatewayABI), to);

	const calldata = contract.methods
		.withdraw(
			toNumChainID(dto.destinationChain),
			[
				{
					receiver: dto.destinationAddress,
					amount: dto.amount,
					tokenId: dto.tokenID,
				},
			],
			web3.utils.toHex(bridgingFee),
			web3.utils.toHex(operationFee),
		)
		.encodeABI();

	return {
		approvalTxs,
		bridgingTx: {
			ethTx: {
				from: dto.senderAddress,
				to,
				value: web3.utils.toHex(originHasCurrencyToken ? 0 : value),
				data: calldata,
			},
			bridgingFee: web3.utils.toHex(bridgingFee),
			operationFee: web3.utils.toHex(operationFee),
			tokenAmount: web3.utils.toHex(
				BigInt(isCurrencyBridging ? '0' : dto.amount),
			),
			tokenID: dto.tokenID,
		},
	};
};

const reactorEthBridgingTx = (
	dto: CreateTransactionDto,
	value: bigint,
	bridgingFee: bigint,
): CreateEthTransactionFullResponseDto => {
	const to = getAppConfig().bridge.addresses.reactorNexusGateway;
	if (!to) {
		throw new BadRequestException('Empty to address');
	}

	const web3Obj = new Web3();
	const contract = new web3Obj.eth.Contract(JSON.parse(reactorGatewayABI), to);

	const calldata = contract.methods
		.withdraw(
			toNumChainID(dto.destinationChain),
			[{ receiver: dto.destinationAddress, amount: dto.amount }],
			web3.utils.toHex(bridgingFee),
		)
		.encodeABI();

	return {
		approvalTxs: [],
		bridgingTx: {
			ethTx: {
				from: dto.senderAddress,
				to,
				value: web3.utils.toHex(value),
				data: calldata,
			},
			bridgingFee: web3.utils.toHex(bridgingFee),
			operationFee: web3.utils.toHex(0),
			tokenAmount: web3.utils.toHex(0),
			tokenID: 0,
		},
	};
};
