import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, SchedulerRegistry } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import {
	Between,
	FindOptionsOrder,
	FindOptionsWhere,
	ILike,
	In,
	IsNull,
	LessThan,
	LessThanOrEqual,
	Like,
	MoreThanOrEqual,
	Repository,
} from 'typeorm';
import { BridgeTransaction } from './bridgeTransaction.entity';
import {
	BridgeTransactionDto,
	BridgeTransactionFilterDto,
	BridgeTransactionResponseDto,
} from './bridgeTransaction.dto';
import {
	BridgingRequestNotFinalStates,
	BridgingRequestState,
	getBridgingRequestStates,
	GetBridgingRequestStatesModel,
	getHasTxFailedRequestStates,
	mapBridgeTransactionToResponse,
	relinkReplacedTransaction,
	updateBridgeTransactionStates,
} from './bridgeTransaction.helper';
import {
	BridgingModeEnum,
	BridgeTxDisplayStatusEnum,
	ChainEnum,
	TransactionStatusEnum,
} from 'src/common/enum';
import { getBridgingMode, isBitcoinChain } from 'src/utils/chainUtils';
import { getLayerZeroMessageByTx } from 'src/layerZeroSync/layerZeroScan.helper';
import { applyLayerZeroMessage } from 'src/layerZeroSync/layerZeroSync.helper';
import { SettingsService } from 'src/settings/settings.service';
import { AppConfigService } from 'src/appConfig/appConfig.service';
import { getRealTokenIDFromEntity } from './utils';
import {
	getBitcoinTxConfirmations,
	isWaitingForBitcoinConfirmations,
} from './bitcoinConfirmations.helper';
import { MAX_PAGE, MAX_PER_PAGE } from 'src/common/dto';

const EVM_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;

@Injectable()
export class BridgeTransactionService {
	constructor(
		@InjectRepository(BridgeTransaction)
		private readonly bridgeTransactionRepository: Repository<BridgeTransaction>,
		private readonly settingsService: SettingsService,
		private readonly schedulerRegistry: SchedulerRegistry,
		private readonly appConfig: AppConfigService,
	) {}

	async get(id: number): Promise<BridgeTransactionDto> {
		const entity = await this.bridgeTransactionRepository.findOne({
			where: { id },
		});
		if (!entity) {
			throw new NotFoundException();
		}

		const response = mapBridgeTransactionToResponse(entity);
		if (isWaitingForBitcoinConfirmations(entity)) {
			response.sourceConfirmations = await getBitcoinTxConfirmations(
				entity.originChain,
				entity.sourceTxHash,
			);
		}

		return response;
	}

	async getByTxHash(
		originChain: ChainEnum,
		txHash: string,
	): Promise<BridgeTransactionDto> {
		const entity = await this.bridgeTransactionRepository.findOne({
			where: { originChain, sourceTxHash: txHash.trim() },
		});
		if (!entity) {
			throw new NotFoundException();
		}

		return mapBridgeTransactionToResponse(entity);
	}

	async getAllFiltered(
		model: BridgeTransactionFilterDto,
	): Promise<BridgeTransactionResponseDto> {
		const baseWhere: Omit<
			FindOptionsWhere<BridgeTransaction>,
			'activeFrom'
		> = {};

		if (model.destinationChain) {
			baseWhere.destinationChain = model.destinationChain;
		}
		if (model.senderAddress) {
			// EVM addresses are case insensitive and the same address can be stored
			// checksummed (indexed from the chain) or lowercase (submitted by a wallet)
			baseWhere.senderAddress = EVM_ADDRESS_REGEX.test(model.senderAddress)
				? ILike(model.senderAddress)
				: model.senderAddress;
		}
		if (model.originChain) {
			baseWhere.originChain = model.originChain;
		}

		if (model.amountFrom && model.amountTo) {
			baseWhere.amountWei = Between(model.amountFrom, model.amountTo);
		} else if (model.amountFrom) {
			baseWhere.amountWei = MoreThanOrEqual(model.amountFrom);
		} else if (model.amountTo) {
			baseWhere.amountWei = LessThanOrEqual(model.amountTo);
		}

		if (model.nativeTokenAmountFrom && model.nativeTokenAmountTo) {
			baseWhere.tokenAmountWei = Between(
				model.nativeTokenAmountFrom,
				model.nativeTokenAmountTo,
			);
		} else if (model.nativeTokenAmountFrom) {
			baseWhere.tokenAmountWei = MoreThanOrEqual(model.nativeTokenAmountFrom);
		} else if (model.nativeTokenAmountTo) {
			baseWhere.tokenAmountWei = LessThanOrEqual(model.nativeTokenAmountTo);
		}

		if (model.receiverAddress) {
			baseWhere.receiverAddresses = Like(model.receiverAddress);
		}

		if (model.onlyReactor) {
			if (!model.destinationChain) {
				baseWhere.destinationChain = In([
					ChainEnum.Prime,
					ChainEnum.Vector,
					ChainEnum.Nexus,
				]);
			}

			if (!model.originChain) {
				baseWhere.originChain = In([
					ChainEnum.Prime,
					ChainEnum.Vector,
					ChainEnum.Nexus,
				]);
			}

			baseWhere.tokenID = 0;
		}

		applyDisplayStatusFilter(baseWhere, model.displayStatus);

		const where: FindOptionsWhere<BridgeTransaction>[] = [
			{
				...baseWhere,
				activeFrom: IsNull(),
			},
			{
				...baseWhere,
				activeFrom: LessThan(new Date()),
			},
		];

		// the DTO validates the limits too, this keeps the query bounded if it is called directly
		const page = Math.min(Math.max(Math.trunc(model.page || 0), 0), MAX_PAGE);
		const take = Math.min(
			Math.max(Math.trunc(model.perPage || 10), 1),
			MAX_PER_PAGE,
		);
		const skip = page * take;

		const orderColumn = resolveOrderByColumn(model.orderBy);
		const orderDirection = model.order === 'asc' ? 'asc' : 'desc';

		const [entities, total] =
			orderColumn === 'status'
				? await this.findFilteredOrderedByDisplayStatus(
						where,
						skip,
						take,
						orderDirection,
					)
				: await this.bridgeTransactionRepository.findAndCount({
						where,
						take,
						skip,
						order: this.buildColumnOrder(orderColumn, orderDirection),
					});

		return {
			items: entities.map((entity) => mapBridgeTransactionToResponse(entity)),
			page: page,
			perPage: take,
			total: total,
		};
	}

	// every 10 seconds
	@Cron('*/10 * * * * *', { name: 'updateStatusesJob' })
	async updateStatuses(): Promise<void> {
		if (this.appConfig.features.statusUpdateModesSupported.length === 0) {
			Logger.warn('cronjob CRONJOB_MODES_SUPPORTED not set');
			return;
		}

		const modesSupported = new Set<string>(
			this.appConfig.features.statusUpdateModesSupported,
		);

		const job = this.schedulerRegistry.getCronJob('updateStatusesJob');
		job.stop();
		try {
			for (const chain of Object.values(ChainEnum)) {
				const entities = await this.bridgeTransactionRepository.find({
					where: [
						{
							status: In(BridgingRequestNotFinalStates),
							originChain: chain,
						},
						// LayerZero transfers recorded before scan filled these in. They are
						// completed from the scan message, after which they drop out of here
						{ originChain: chain, isLayerZero: true, senderAddress: '' },
						{
							originChain: chain,
							isLayerZero: true,
							status: TransactionStatusEnum.ExecutedOnDestination,
							destinationTxHash: IsNull(),
						},
					],
				});
				if (entities.length > 0) {
					const modelsReactor: GetBridgingRequestStatesModel[] = [];
					const modelsPendingReactor: GetBridgingRequestStatesModel[] = [];
					const modelsSkyline: GetBridgingRequestStatesModel[] = [];
					const modelsPendingSkyline: GetBridgingRequestStatesModel[] = [];
					const layerZeroEntities: BridgeTransaction[] = [];
					for (const entity of entities) {
						// handle layer zero
						if (entity.isLayerZero) {
							// LayerZero transfers are always on mainnet, a testnet instance never queries them
							if (
								modesSupported.has(BridgingModeEnum.LayerZero) &&
								this.appConfig.app.isMainnet
							) {
								layerZeroEntities.push(entity);
							}

							continue;
						}

						const model: GetBridgingRequestStatesModel = {
							txHash: entity.sourceTxHash,
							destinationChainId: entity.destinationChain,
							txRaw: entity.txRaw,
						};

						// txs recorded before the indexer do not have the mode stored
						let bridgingMode = entity.bridgingMode;
						if (!bridgingMode) {
							const tokenID = getRealTokenIDFromEntity(
								this.settingsService.SettingsResponse.directionConfig,
								entity,
							);
							if (!tokenID) {
								Logger.error(
									`failed to get real tokenID for entity: ${entity.originChain} ${entity.sourceTxHash}`,
								);

								continue;
							}

							bridgingMode = getBridgingMode(
								entity.originChain,
								entity.destinationChain,
								tokenID,
								this.settingsService.SettingsResponse,
							);
							if (!bridgingMode) {
								continue;
							}
						}

						if (bridgingMode === BridgingModeEnum.Skyline) {
							if (modesSupported.has(BridgingModeEnum.Skyline)) {
								modelsSkyline.push(model);
							}
						} else {
							if (modesSupported.has(BridgingModeEnum.Reactor)) {
								modelsReactor.push(model);
							}
						}

						if (
							entity.status === TransactionStatusEnum.Pending &&
							(!!entity.txRaw || isBitcoinChain(entity.originChain))
						) {
							if (bridgingMode === BridgingModeEnum.Skyline) {
								if (modesSupported.has(BridgingModeEnum.Skyline)) {
									modelsPendingSkyline.push(model);
								}
							} else {
								if (modesSupported.has(BridgingModeEnum.Reactor)) {
									modelsPendingReactor.push(model);
								}
							}
						}
					}

					const [
						statesSkyline,
						statesReactor,
						statesTxFailedSkyline,
						statesTxFailedReactor,
						updatedLayerZeroTransactions,
					] = await Promise.all([
						getBridgingRequestStates(
							chain,
							BridgingModeEnum.Skyline,
							modelsSkyline,
						),
						getBridgingRequestStates(
							chain,
							BridgingModeEnum.Reactor,
							modelsReactor,
						),
						getHasTxFailedRequestStates(
							chain,
							BridgingModeEnum.Skyline,
							modelsPendingSkyline,
						),
						getHasTxFailedRequestStates(
							chain,
							BridgingModeEnum.Reactor,
							modelsPendingReactor,
						),
						this.updateLayerZeroTransactions(layerZeroEntities),
					]);

					Object.keys(statesSkyline).length > 0 &&
						Logger.debug(
							`updateStatuses - got bridging request states skyline: ${JSON.stringify(statesSkyline)}`,
						);
					Object.keys(statesReactor).length > 0 &&
						Logger.debug(
							`updateStatuses - got bridging request states reactor: ${JSON.stringify(statesReactor)}`,
						);
					Object.keys(statesTxFailedSkyline).length > 0 &&
						Logger.debug(
							`updateStatuses - got has tx failed request states skyline: ${JSON.stringify(statesTxFailedSkyline)}`,
						);
					Object.keys(statesTxFailedReactor).length > 0 &&
						Logger.debug(
							`updateStatuses - got has tx failed request states reactor: ${JSON.stringify(statesTxFailedReactor)}`,
						);

					const updatedBridgeTransactions = updateBridgeTransactionStates(
						entities,
						{
							...statesSkyline,
							...statesReactor,
						},
						{ ...statesTxFailedReactor, ...statesTxFailedSkyline },
					);

					Object.keys(updatedBridgeTransactions).length > 0 &&
						Logger.debug(
							`updateStatuses - updatedBridgeTransactions: ${JSON.stringify(updatedBridgeTransactions)}`,
						);

					updatedLayerZeroTransactions.length > 0 &&
						Logger.debug(
							`updateStatuses - updated layer zero transactions: ${JSON.stringify(updatedLayerZeroTransactions)}`,
						);

					await this.bridgeTransactionRepository.save([
						...updatedBridgeTransactions,
						...updatedLayerZeroTransactions,
					]);

					// after the save above, which would insert a replacement removed here again
					await this.relinkReplacedTransactions(
						entities,
						statesTxFailedSkyline,
					);
				}
			}
		} finally {
			job.start();

			Logger.debug('Job updateStatusesJob executed');
		}
	}

	private async relinkReplacedTransactions(
		entities: BridgeTransaction[],
		states: { [key: string]: BridgingRequestState },
	): Promise<void> {
		for (const { id, sourceTxHash } of entities) {
			const replacedBy = states[sourceTxHash]?.replacedBy;
			if (!replacedBy) {
				continue;
			}

			try {
				await this.bridgeTransactionRepository.manager.transaction(
					async (manager) => {
						const repository = manager.getRepository(BridgeTransaction);
						const original = await repository.findOne({
							where: {
								id,
								sourceTxHash,
								status: TransactionStatusEnum.Pending,
							},
						});
						if (!original) {
							return;
						}

						const replacement = await repository.findOne({
							where: { sourceTxHash: replacedBy },
						});
						if (replacement) {
							await repository.delete(replacement.id);
						}

						await repository.save(
							relinkReplacedTransaction(original, replacement, replacedBy),
						);
					},
				);

				Logger.log(`tx ${sourceTxHash} was replaced by ${replacedBy}`);
			} catch (e) {
				// nothing was changed, the next run tries again
				Logger.error(
					`Error while relinking tx ${sourceTxHash} to ${replacedBy}: ${e}`,
					(e as Error)?.stack,
				);
			}
		}
	}

	/**
	 * Updates LayerZero transfers from their scan messages and returns the ones
	 * that changed. Transfers whose message can not be read are left as they are.
	 */
	private async updateLayerZeroTransactions(
		entities: BridgeTransaction[],
	): Promise<BridgeTransaction[]> {
		const messages = await Promise.all(
			entities.map((entity) => getLayerZeroMessageByTx(entity.sourceTxHash)),
		);

		return entities.filter(
			(entity, i) =>
				!!messages[i] && applyLayerZeroMessage(entity, messages[i]),
		);
	}

	/**
	 * `id` is always appended as the last sort key. The chosen column can hold
	 * duplicates (e.g. several pending txs), and without a unique tiebreaker
	 * the DB is free to return those rows in a different order on every fetch.
	 */
	private buildColumnOrder(
		orderColumn: keyof BridgeTransaction,
		orderDirection: 'asc' | 'desc',
	): FindOptionsOrder<BridgeTransaction> {
		if (orderColumn === 'finishedAt') {
			return {
				finishedAt: {
					direction: orderDirection,
					nulls: 'LAST',
				},
				id: 'desc',
			};
		}
		return { [orderColumn]: orderDirection, id: 'desc' };
	}

	/**
	 * History shows success vs refunded (and pending vs refunding) from
	 * `status` + `isRefund`. Sorting the raw `status` column interleaves them.
	 * Rank matches the UI labels alphabetically: failed, pending, refunded,
	 * refunding, success.
	 */
	private findFilteredOrderedByDisplayStatus(
		where: FindOptionsWhere<BridgeTransaction>[],
		skip: number,
		take: number,
		orderDirection: 'asc' | 'desc',
	): Promise<[BridgeTransaction[], number]> {
		const direction = orderDirection.toUpperCase() as 'ASC' | 'DESC';
		const qb = this.bridgeTransactionRepository.createQueryBuilder('tx');
		qb.setFindOptions({ where, skip, take });
		qb.orderBy(
			`CASE
				WHEN tx.status = :invalidRequest THEN 0
				WHEN tx.isRefund = true AND tx.status = :executed THEN 2
				WHEN tx.isRefund = true THEN 3
				WHEN tx.status = :executed THEN 4
				ELSE 1
			END`,
			direction,
		)
			.addOrderBy('tx.id', 'DESC')
			.setParameters({
				invalidRequest: TransactionStatusEnum.InvalidRequest,
				executed: TransactionStatusEnum.ExecutedOnDestination,
			});
		return qb.getManyAndCount();
	}
}

function applyDisplayStatusFilter(
	baseWhere: FindOptionsWhere<BridgeTransaction>,
	displayStatus?: BridgeTxDisplayStatusEnum,
) {
	if (!displayStatus) {
		return;
	}

	switch (displayStatus) {
		case BridgeTxDisplayStatusEnum.Success:
			baseWhere.status = TransactionStatusEnum.ExecutedOnDestination;
			baseWhere.isRefund = false;
			return;
		case BridgeTxDisplayStatusEnum.Failed:
			baseWhere.status = TransactionStatusEnum.InvalidRequest;
			return;
		case BridgeTxDisplayStatusEnum.Pending:
			baseWhere.status = In(BridgingRequestNotFinalStates);
			baseWhere.isRefund = false;
			return;
		case BridgeTxDisplayStatusEnum.Refunded:
			baseWhere.status = TransactionStatusEnum.ExecutedOnDestination;
			baseWhere.isRefund = true;
			return;
		case BridgeTxDisplayStatusEnum.Refunding:
			baseWhere.status = In(BridgingRequestNotFinalStates);
			baseWhere.isRefund = true;
			return;
	}
}

const ORDER_BY_COLUMNS: Record<string, keyof BridgeTransaction> = {
	createdAt: 'createdAt',
	finishedAt: 'finishedAt',
	originChain: 'originChain',
	destinationChain: 'destinationChain',
	status: 'status',
	senderAddress: 'senderAddress',
	receiverAddresses: 'receiverAddresses',
	amount: 'amountWei',
	amountWei: 'amountWei',
	nativeTokenAmount: 'tokenAmountWei',
	tokenAmountWei: 'tokenAmountWei',
};

function resolveOrderByColumn(orderBy?: string): keyof BridgeTransaction {
	return (orderBy && ORDER_BY_COLUMNS[orderBy]) || 'createdAt';
}
