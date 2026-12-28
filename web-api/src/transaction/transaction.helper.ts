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
	isBitcoinChain,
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
	getUrlAndApiKey,
	convertLamportsToWei,
	convertSatsToWei,
} from 'src/utils/generalUtils';
import { parseBitcoinAddress } from 'src/utils/Address/bitcoinAddress';
import { Utxo } from 'src/blockchain/dto';
import { getAppConfig } from 'src/appConfig/appConfig';
import {
	getCurrencyIDFromDirectionConfig,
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

/**
 * The oracle refunds a request to Bitcoin that breaks any of these rules. For the other source chains
 * cardano-api checks them.
 */
const validateBitcoinPayout = (
	dto: CreateTransactionDto,
	bridgingSettings: BridgingSettingsDto,
	isWrappedCurrencyBridging: boolean,
	isMainnet: boolean,
) => {
	if (!isWrappedCurrencyBridging) {
		throw new BadRequestException(
			`Only wrapped bitcoin can be bridged to ${dto.destinationChain}`,
		);
	}

	const address = parseBitcoinAddress(dto.destinationAddress, isMainnet);
	if (!address) {
		throw new BadRequestException(
			`Invalid Bitcoin destination address: ${dto.destinationAddress}`,
		);
	}

	const amount = BigInt(dto.amount);
	const weiPerSat = BigInt(convertSatsToWei('1'));
	if (amount % weiPerSat !== BigInt(0)) {
		throw new BadRequestException(
			`Amount: ${amount} is not a whole number of satoshis`,
		);
	}

	const sats = amount / weiPerSat;
	if (sats < address.dustLimit) {
		throw new BadRequestException(
			`Amount: ${sats} satoshis is less than the ${address.dustLimit} this address can receive`,
		);
	}

	const maxSats =
		bridgingSettings.bitcoinMaxAmountAllowedToBridgeSats?.[
			dto.destinationChain
		];
	if (!maxSats) {
		throw new InternalServerErrorException(
			`No maximum amount for chain: ${dto.destinationChain}`,
		);
	}
	if (sats > BigInt(maxSats)) {
		throw new BadRequestException(
			`Amount: ${sats} satoshis more than max allowed: ${maxSats}`,
		);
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

	let minValue: bigint;
	if (isBitcoinChain(destChain)) {
		validateBitcoinPayout(
			dto,
			bridgingSettings,
			isWrappedCurrencyBridging,
			appConfig.app.isMainnet,
		);

		const minValueSrc = BigInt(
			bridgingSettings.minColCoinsAllowedToBridge[dto.originChain] || '0',
		);
		const minValueDst = BigInt(
			convertSatsToWei(
				bridgingSettings.minColCoinsAllowedToBridge[destChain] || '0',
			),
		);

		minValue = minValueSrc > minValueDst ? minValueSrc : minValueDst;
	} else if (isSolanaChain(destChain)) {
		minValue = BigInt(
			convertLamportsToWei(
				bridgingSettings.minColCoinsAllowedToBridge[dto.destinationChain],
			), //TODO: check if this is correct
		);
	} else if (isCardanoChain(destChain) && isWrappedCurrencyBridging) {
		minValue = BigInt(
			convertDfmToWei(bridgingSettings.minUtxoChainValue[dto.destinationChain]),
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
		const minValueDst = isEvmChain(destChain)
			? BigInt(bridgingSettings.minColCoinsAllowedToBridge[destChain] || '0')
			: BigInt(
					convertDfmToWei(
						bridgingSettings.minColCoinsAllowedToBridge[destChain],
					),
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
	} else if (!isBitcoinChain(destChain)) {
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

	if (isCurrencyBridging) {
		const maxAllowedToBridge = BigInt(
			bridgingSettings.maxAmountAllowedToBridge || '0',
		);

		if (
			maxAllowedToBridge !== BigInt(0) &&
			maxAllowedToBridge < BigInt(dto.amount)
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
			maxTokenAmountAllowedToBridge < BigInt(dto.amount)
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

	let approvalTx: EthTransactionResponseDto | undefined;
	if (!isCurrencyBridging && tokenInfo.lockUnlock) {
		const to = tokenInfo.chainSpecific;

		const erc20Contract = new web3Obj.eth.Contract(JSON.parse(erc20ABI), to);

		const calldata = erc20Contract.methods
			.approve(
				getSkylineNativeTokenWalletAddress(dto.originChain),
				web3.utils.toHex(BigInt(dto.amount)),
			)
			.encodeABI();

		approvalTx = {
			from: dto.senderAddress,
			to,
			value: web3.utils.toHex(0),
			data: calldata,
		};
	}

	const to = getSkylineGatewayAddress(dto.originChain);
	if (!to) {
		throw new BadRequestException('Empty to address');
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
		approvalTx,
		bridgingTx: {
			ethTx: {
				from: dto.senderAddress,
				to,
				value: web3.utils.toHex(value),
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
