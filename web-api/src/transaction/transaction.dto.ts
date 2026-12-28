import { ApiExtraModels, ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
	ArrayMaxSize,
	IsArray,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsObject,
	IsOptional,
	IsPositive,
	IsString,
	Matches,
	Min,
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
	@IsObject()
	@ValidateNested()
	@Type(() => EthTransactionResponseDto)
	@ApiProperty({
		description: 'Approval tx for the bridging tx',
		type: EthTransactionResponseDto,
		nullable: true,
	})
	approvalTx?: EthTransactionResponseDto;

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

export class BitcoinUtxoDto {
	@Matches(/^[0-9a-fA-F]{64}$/)
	@ApiProperty({ description: 'Transaction hash' })
	hash: string;

	@IsInt()
	@Min(0)
	@ApiProperty({ description: 'Output index' })
	index: number;
}

export class CreateBitcoinTransactionDto extends CreateTransactionDto {
	@IsOptional()
	@Matches(/^([0-9a-fA-F]{64}|[0-9a-fA-F]{66})$/)
	@ApiProperty({
		description:
			'Public key of the sender address in hex, as the wallet returns it. Required for P2SH addresses, recommended for taproot ones',
		nullable: true,
		required: false,
	})
	senderPublicKey?: string;

	@IsOptional()
	@IsArray()
	@ArrayMaxSize(1000)
	@ValidateNested({ each: true })
	@Type(() => BitcoinUtxoDto)
	@ApiProperty({
		description:
			'UTXOs of the sender that must not be spent, such as those that carry inscriptions or runes',
		nullable: true,
		required: false,
		isArray: true,
		type: BitcoinUtxoDto,
	})
	skipUtxos?: BitcoinUtxoDto[];
}

export class BitcoinTransactionResponseDto {
	@IsNotEmpty()
	@ApiProperty({
		description: 'Unsigned transaction as a PSBT, encoded as base64',
	})
	psbt: string;

	@ApiProperty({
		description: 'Number of inputs. The sender address signs all of them',
	})
	inputCount: number;

	@ApiProperty({ description: 'Network fee, in satoshis' })
	txFee: string;

	@ApiProperty({
		description: 'Fee rate the network fee is computed from, in sat/vB',
	})
	feeRate: number;
}

@ApiExtraModels(BitcoinTransactionResponseDto)
export class BridgingBitcoinTransactionResponseDto {
	@IsNotEmpty()
	@IsObject()
	@ValidateNested()
	@Type(() => BitcoinTransactionResponseDto)
	@ApiProperty({
		description: 'Bitcoin tx to be signed',
		type: BitcoinTransactionResponseDto,
	})
	btcTx: BitcoinTransactionResponseDto;

	@ApiProperty({ description: 'Bridging fee, in satoshis' })
	bridgingFee: string;

	@ApiProperty({ description: 'Operation fee, in satoshis' })
	operationFee: string;

	@ApiProperty({
		description:
			'Amount the receiver gets, in satoshis. Up to 99 satoshis lower than requested for Cardano chains, which have 6 decimals',
	})
	amount: string;

	@ApiProperty()
	tokenID: number;
}

@ApiExtraModels(
	BitcoinTransactionResponseDto,
	BridgingBitcoinTransactionResponseDto,
)
export class CreateBitcoinTransactionFullResponseDto {
	@IsNotEmpty()
	@IsObject()
	@ValidateNested()
	@Type(() => BridgingBitcoinTransactionResponseDto)
	@ApiProperty({
		description: 'Bitcoin Bridging tx',
		type: BridgingBitcoinTransactionResponseDto,
	})
	bridgingTx: BridgingBitcoinTransactionResponseDto;
}

export class BitcoinTransactionFeeResponseDto {
	@ApiProperty({
		description: 'Network fee on the source chain, in satoshis',
	})
	fee: string;

	@ApiProperty({ description: 'Bridging fee, in satoshis' })
	bridgingFee: string;

	@ApiProperty({ description: 'Operation fee, in satoshis' })
	operationFee: string;
}

export class SubmitBitcoinTransactionDto {
	@IsString()
	@IsNotEmpty()
	@ApiProperty({
		description:
			"PSBT from createBitcoin signed by the sender's wallet, encoded as base64 or hex",
	})
	psbt: string;
}

export class SubmitBitcoinTransactionResponseDto {
	@ApiProperty({ description: 'Transaction hash' })
	txHash: string;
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
