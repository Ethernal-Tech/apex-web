import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Post,
	Query,
} from '@nestjs/common';
import { TransactionService } from './transaction.service';
import {
	CreateCardanoTransactionResponseDto,
	CreateTransactionDto,
	CreateEthTransactionFullResponseDto,
	CardanoTransactionFeeResponseDto,
	CreateSolanaTransactionFullResponseDto,
	SolanaTxStatusResponseDto,
	BitcoinTransactionFeeResponseDto,
	CreateBitcoinTransactionDto,
	CreateBitcoinTransactionFullResponseDto,
	SubmitBitcoinTransactionDto,
	SubmitBitcoinTransactionResponseDto,
} from './transaction.dto';
import { ApiResponse, ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { ChainEnum } from 'src/common/enum';
import { getSolanaTxStatus } from './solanaTxStatus.helper';
import {
	LayerZeroTransferDto as LayerZeroTransferDto,
	LayerZeroTransferResponseDto,
} from './layerzerotransaction.dto';

@ApiTags('Transaction')
@Controller('transaction')
export class TransactionController {
	constructor(private readonly transactionService: TransactionService) {}

	@ApiOperation({
		summary: 'Create a bridging transaction',
		description:
			'Builds a bridging transaction with all required fees and metadata. The transaction must be signed and submitted separately.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: CreateCardanoTransactionResponseDto,
		description:
			'OK - Returns the raw transaction data, transaction hash, and calculated bridging fee and amounts.',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request - Error while creating bridging transaction.',
	})
	@ApiResponse({
		status: HttpStatus.INTERNAL_SERVER_ERROR,
		description: 'Internal server Error',
	})
	@HttpCode(HttpStatus.OK)
	@Post('createCardano')
	async createCardano(
		@Body() model: CreateTransactionDto,
	): Promise<CreateCardanoTransactionResponseDto> {
		return await this.transactionService.createCardano(model);
	}

	@ApiOperation({
		summary: 'Get fees required for a bridging transaction',
		description:
			'Returns the transaction and bridging fees that the sender must pay on the source chain. The bridging fee covers the cost for the fee payer to submit the transaction on the destination chain.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: CardanoTransactionFeeResponseDto,
		description: 'OK - Returns calculated fees.',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request - Error while getting bridging transaction fees.',
	})
	@ApiResponse({
		status: HttpStatus.INTERNAL_SERVER_ERROR,
		description: 'Internal server Error',
	})
	@HttpCode(HttpStatus.OK)
	@Post('getCardanoTxFee')
	async getCardanoTxFee(
		@Body() model: CreateTransactionDto,
	): Promise<CardanoTransactionFeeResponseDto> {
		return await this.transactionService.getCardanoTxFee(model);
	}

	@ApiOperation({
		summary: 'Create an EVM bridging transaction',
		description:
			'Builds a bridging transaction with all required fees and metadata. The transaction must be signed and submitted separately.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: CreateEthTransactionFullResponseDto,
		description: 'Success',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request',
	})
	@HttpCode(HttpStatus.OK)
	@Post('createEth')
	createEth(
		@Body() model: CreateTransactionDto,
	): CreateEthTransactionFullResponseDto {
		return this.transactionService.createEth(model);
	}

	@ApiOperation({
		summary: 'Create a Solana bridging transaction',
		description:
			'Builds a bridging transaction with all required fees and metadata. The transaction must be signed and submitted separately.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: CreateSolanaTransactionFullResponseDto,
		description: 'Success',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request',
	})
	@HttpCode(HttpStatus.OK)
	@Post('createSolana')
	async createSolana(
		@Body() model: CreateTransactionDto,
	): Promise<CreateSolanaTransactionFullResponseDto> {
		return await this.transactionService.createSolana(model);
	}

	@ApiOperation({
		summary: 'Create a Bitcoin bridging transaction',
		description:
			'Builds a deposit as an unsigned PSBT. The sender signs it, without broadcasting, and passes it to submitBitcoin. All amounts are in satoshis.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: CreateBitcoinTransactionFullResponseDto,
		description: 'Success',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request',
	})
	@HttpCode(HttpStatus.OK)
	@Post('createBitcoin')
	async createBitcoin(
		@Body() model: CreateBitcoinTransactionDto,
	): Promise<CreateBitcoinTransactionFullResponseDto> {
		return await this.transactionService.createBitcoin(model);
	}

	@ApiOperation({
		summary: 'Get fees required for a Bitcoin bridging transaction',
		description:
			'Returns the network, bridging and operation fee, in satoshis, that the sender pays on top of the bridged amount.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: BitcoinTransactionFeeResponseDto,
		description: 'Success',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request',
	})
	@HttpCode(HttpStatus.OK)
	@Post('getBitcoinTxFee')
	async getBitcoinTxFee(
		@Body() model: CreateBitcoinTransactionDto,
	): Promise<BitcoinTransactionFeeResponseDto> {
		return await this.transactionService.getBitcoinTxFee(model);
	}

	@ApiOperation({
		summary: 'Broadcast a signed Bitcoin bridging transaction',
		description:
			'Proxied to cardano-api, which checks that the transaction is a deposit to the current bridging address. Sending the same transaction again is not an error.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: SubmitBitcoinTransactionResponseDto,
		description: 'Success',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request',
	})
	@ApiResponse({
		status: HttpStatus.BAD_GATEWAY,
		description:
			'No answer, so the transaction may have been broadcast. Send the same one again',
	})
	@HttpCode(HttpStatus.OK)
	@Post('submitBitcoin')
	async submitBitcoin(
		@Body() model: SubmitBitcoinTransactionDto,
	): Promise<SubmitBitcoinTransactionResponseDto> {
		return await this.transactionService.submitBitcoin(model);
	}

	@ApiOperation({
		summary: 'Get the status of a submitted Solana transaction',
		description:
			'Proxied to cardano-api. Reports whether the transaction landed: confirmed, failed, pending, or expired.',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: SolanaTxStatusResponseDto,
		description: 'Success',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request',
	})
	@ApiQuery({
		name: 'chain',
		required: true,
		enum: ChainEnum,
		enumName: 'ChainEnum',
	})
	@ApiQuery({ name: 'signature', required: true, type: String })
	@ApiQuery({
		name: 'lastValidBlockHeight',
		required: true,
		type: String,
		description: 'lastValidBlockHeight returned by createSolana',
	})
	@HttpCode(HttpStatus.OK)
	@Get('solanaTxStatus')
	async solanaTxStatus(
		@Query('chain') chain: string,
		@Query('signature') signature: string,
		@Query('lastValidBlockHeight') lastValidBlockHeight: string,
	): Promise<SolanaTxStatusResponseDto> {
		return getSolanaTxStatus(chain, signature, lastValidBlockHeight);
	}

	@ApiOperation({
		summary: 'Layer Zero transfer proxy call',
		description: 'Layer Zero transfer proxy call',
	})
	@ApiResponse({
		status: HttpStatus.OK,
		type: LayerZeroTransferResponseDto,
		description: 'OK - Returns data recieved from Layer Zero API.',
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Bad Request - Error',
	})
	@HttpCode(HttpStatus.OK)
	@Post('layerZeroTransfer')
	async layerZeroTransfer(
		@Body() model: LayerZeroTransferDto,
	): Promise<LayerZeroTransferResponseDto> {
		return this.transactionService.transferLayerZero(model);
	}
}
