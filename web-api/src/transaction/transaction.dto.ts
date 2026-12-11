import { ApiExtraModels, ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
	IsArray,
	IsEnum,
	IsNotEmpty,
	IsObject,
	IsPositive,
	ValidateNested,
} from 'class-validator';
import { ChainApexBridgeEnum } from 'src/common/enum';
import { NotSame } from 'src/decorators/notSame.decorator';

export class CreateTransactionDto {
	@IsNotEmpty()
	@ApiProperty({
		description:
			'Address that initiates the bridging request on the source chain',
	})
	senderAddress: string;

	@IsNotEmpty()
	@IsEnum(ChainApexBridgeEnum)
	@ApiProperty({
		description: 'Source chain ID',
		enum: ChainApexBridgeEnum,
		enumName: 'ChainApexBridgeEnum',
	})
	originChain: ChainApexBridgeEnum;

	@IsNotEmpty()
	@IsEnum(ChainApexBridgeEnum)
	@NotSame('originChain')
	@ApiProperty({
		description: 'Destination chain ID',
		enum: ChainApexBridgeEnum,
		enumName: 'ChainApexBridgeEnum',
	})
	destinationChain: ChainApexBridgeEnum;

	@IsNotEmpty()
	@ApiProperty({
		description: 'Receiver address on destination chain',
	})
	destinationAddress: string;

	@IsNotEmpty()
	@ApiProperty({
		description: 'Amount to be bridged',
	})
	amount: string;

	@IsNotEmpty()
	@ApiProperty({
		description: 'id of the token',
	})
	tokenID: number;

	@ApiProperty({
		description:
			'Fee covering the submission of the transaction on the destination chain',
		nullable: true,
		required: false,
	})
	bridgingFee?: string;

	@ApiProperty({
		description:
			'Fee covering the operational cost of processing the bridging request',
		nullable: true,
		required: false,
	})
	operationFee?: string;

	@ApiProperty({
		description: 'Key used to enable caching of spent UTXOs',
		nullable: true,
		required: false,
	})
	utxoCacheKey?: string;
}

export class CreateCardanoTransactionResponseTokenAmountDto {
	@IsNotEmpty()
	@ApiProperty({
		description: 'ID of the token',
	})
	tokenID: number;

	@IsNotEmpty()
	@ApiProperty({
		description: 'amount of the token',
	})
	amount: string;
}

export class CreateCardanoTransactionResponseDto {
	@IsNotEmpty()
	@ApiProperty({
		description: 'Raw transaction data, encoded as a hexadecimal string',
	})
	txRaw: string;

	@IsNotEmpty()
	@ApiProperty({
		description: 'Transaction hash',
	})
	txHash: string;

	@IsNotEmpty()
	@IsPositive()
	@ApiProperty({
		description:
			'Bridging fee for covering submission on the destination chain, expressed in Lovelace',
	})
	bridgingFee: string;

	@ApiProperty({
		description:
			'Operation fee for covering operation costs of the bridge, expressed in Lovelace',
	})
	operationFee: string;

	@IsNotEmpty()
	@ApiProperty({
		description: 'Amount of currency to be bridged, expressed in Lovelace',
	})
	amount: string;

	@ApiProperty({
		description: 'Amounts of tokens to be bridged',
		nullable: true,
		required: false,
		isArray: true,
		type: CreateCardanoTransactionResponseTokenAmountDto,
	})
	nativeTokenAmount?: CreateCardanoTransactionResponseTokenAmountDto[];
}

export class CardanoTransactionFeeResponseDto {
	@IsPositive()
	@ApiProperty({
		description: 'Transaction fee on the source chain, expressed in Lovelace',
	})
	fee: string;

	@IsPositive()
	@ApiProperty({
		description:
			'Bridging fee for covering submission on the destination chain, expressed in Lovelace',
	})
	bridgingFee: string;

	@ApiProperty({
		description:
			'Operation fee for covering operation costs of the bridge, expressed in Lovelace',
	})
	operationFee: string;
}

export class EthTransactionResponseDto {
	@IsNotEmpty()
	@ApiProperty()
	from: string;

	@IsNotEmpty()
	@ApiProperty()
	to: string;

	@ApiProperty({ nullable: true, required: false })
	value?: string;

	@IsNotEmpty()
	@ApiProperty()
	data: string;
}

@ApiExtraModels(EthTransactionResponseDto)
export class BridgingEthTransactionResponseDto {
	@IsNotEmpty()
	@IsObject()
	@ValidateNested()
	@Type(() => EthTransactionResponseDto)
	@ApiProperty({
		description: 'Eth tx to be executed',
		type: EthTransactionResponseDto,
	})
	ethTx: EthTransactionResponseDto;

	@IsNotEmpty()
	@ApiProperty()
	bridgingFee: string;

	@ApiProperty()
	operationFee: string;

	@ApiProperty()
	tokenAmount: string;

	@ApiProperty()
	tokenID: number;
}

@ApiExtraModels(EthTransactionResponseDto, BridgingEthTransactionResponseDto)
export class CreateEthTransactionFullResponseDto {
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => EthTransactionResponseDto)
	@ApiProperty({
		description:
			'Approval txs the sender has to send, in order, before the bridging tx. Empty when none are needed.',
		type: () => [EthTransactionResponseDto],
	})
	approvalTxs: EthTransactionResponseDto[];

	@IsNotEmpty()
	@IsObject()
	@ValidateNested()
	@Type(() => BridgingEthTransactionResponseDto)
	@ApiProperty({
		description: 'Eth Bridging tx',
		type: BridgingEthTransactionResponseDto,
	})
	bridgingTx: BridgingEthTransactionResponseDto;
}

export class SolanaTransactionResponseDto {
	@IsNotEmpty()
	@ApiProperty({
		description: 'Unsigned Solana transaction, encoded as base64',
	})
	txRaw: string;

	@IsNotEmpty()
	@ApiProperty({
		description: 'Block through which the tx blockhash stays valid',
	})
	lastValidBlockHeight: string;

	@IsNotEmpty()
	@ApiProperty({
		description: 'Network fee the fee payer pays for this tx, in lamports',
	})
	txFee: string;
}

@ApiExtraModels(SolanaTransactionResponseDto)
export class BridgingSolanaTransactionResponseDto {
	@IsNotEmpty()
	@IsObject()
	@ValidateNested()
	@Type(() => SolanaTransactionResponseDto)
	@ApiProperty({
		description: 'Solana tx to be executed',
		type: SolanaTransactionResponseDto,
	})
	solTx: SolanaTransactionResponseDto;

	@IsNotEmpty()
	@ApiProperty()
	bridgingFee: string;

	@ApiProperty()
	operationFee: string;

	@ApiProperty()
	tokenAmount: string;

	@ApiProperty()
	tokenID: number;
}

@ApiExtraModels(
	SolanaTransactionResponseDto,
	BridgingSolanaTransactionResponseDto,
)
export class CreateSolanaTransactionFullResponseDto {
	@IsNotEmpty()
	@IsObject()
	@ValidateNested()
	@Type(() => BridgingSolanaTransactionResponseDto)
	@ApiProperty({
		description: 'Solana Bridging tx',
		type: BridgingSolanaTransactionResponseDto,
	})
	bridgingTx: BridgingSolanaTransactionResponseDto;
}

export class ErrorResponseDto {
	@IsNotEmpty()
	@ApiProperty()
	err: string;
}

export enum SolanaTxStatusEnum {
	Pending = 'pending',
	Confirmed = 'confirmed',
	Failed = 'failed',
	Expired = 'expired',
}

export class SolanaTxStatusResponseDto {
	@ApiProperty({
		enum: SolanaTxStatusEnum,
		enumName: 'SolanaTxStatusEnum',
		description:
			'pending: not confirmed yet, blockhash still valid. confirmed: executed. ' +
			'failed: in a block, execution failed. expired: not found and the blockhash expired, so it can never land.',
	})
	status: SolanaTxStatusEnum;

	@ApiProperty({
		required: false,
		description: 'Execution error reported by the node, set only when failed',
	})
	err?: string;
}
