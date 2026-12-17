import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { hasCurrencyToken, retryForever } from 'src/utils/generalUtils';
import {
	BridgingSettingsDirectionConfigDto,
	BridgingSettingsEcosystemTokenDto,
	BridgingSettingsTokenDto,
	BridgingSettingsTokenPairDto,
	LayerZeroChainSettingsDto,
	ReactorOnlySettingsResponseDto,
	SettingsFullResponseDto,
	SettingsResponseDto,
} from './settings.dto';
import { ErrorResponseDto } from 'src/transaction/transaction.dto';
import {
	BridgingModeEnum,
	ChainApexBridgeEnum,
	ChainEnum,
	TxTypeEnum,
} from 'src/common/enum';
import { AppConfigService } from 'src/appConfig/appConfig.service';
import { Cron, SchedulerRegistry } from '@nestjs/schedule';
import { getReactorValidatorChangeStatus } from './settings.helper';
import {
	getCurrencyIDFromDirectionConfig,
	getSkylineCurrencyTokenAddresses,
	getSkylineGatewayAddress,
	Lovelace,
} from './utils';
import {
	evmChainsFromDirectionConfig,
	readGatewayPaused,
	resolveSkylineEvmAddresses,
} from './gatewayAddresses.helper';

const RETRY_DELAY_MS = 5000;
const settingsApiPath = `/api/CardanoTx/GetSettings`;
const lzEthID = 1000001;
const bapexID = 1000002;
const bnapexID = 1000003;
const bnbID = 1000004;

@Injectable()
export class SettingsService {
	SettingsResponse: SettingsFullResponseDto;
	reactorValidatorChangeStatus: boolean;
	/** Last known pause state per chain; a chain never read is not in it. */
	private readonly chainPaused = new Map<ChainApexBridgeEnum, boolean>();

	constructor(
		private readonly schedulerRegistry: SchedulerRegistry,
		private readonly appConfig: AppConfigService,
	) {}

	async init() {
		this.reactorValidatorChangeStatus = await getReactorValidatorChangeStatus(
			this.appConfig,
		);

		const skylineUrl = this.appConfig.cardanoSkylineApiUrl;
		const skylineApiKey = process.env.CARDANO_API_SKYLINE_API_KEY;

		if (!skylineUrl || !skylineApiKey) {
			throw new Error('cardano api url or api key not defined for skyline');
		}

		const reactorUrl = this.appConfig.cardanoReactorApiUrl;
		const reactorApiKey = process.env.CARDANO_API_REACTOR_API_KEY;

		if (!reactorUrl || !reactorApiKey) {
			throw new Error('cardano api url or api key not defined for reactor');
		}

		const [skylineSettings, reactorSettings] = await Promise.all([
			retryForever(
				() => this.fetchOnce<SettingsResponseDto>(skylineUrl, skylineApiKey),
				RETRY_DELAY_MS,
			),
			retryForever(
				() =>
					this.fetchOnce<ReactorOnlySettingsResponseDto>(
						reactorUrl,
						reactorApiKey,
					),
				RETRY_DELAY_MS,
			),
		]);

		// LayerZero has no testnet, its OFTs and transfers are always on mainnet. A testnet
		// instance must never offer them, even if LAYERZERO_CONFIG is set
		const isLayerZeroEnabled = this.appConfig.app.isMainnet;
		const layerZeroChains = (
			isLayerZeroEnabled ? this.appConfig.layerZero.networks : []
		)
			.map((network) => {
				if (!network.chain || !network.oftAddress) {
					return undefined;
				}

				const item = new LayerZeroChainSettingsDto();
				item.chain = network.chain as ChainEnum;
				item.oftAddress = network.oftAddress;
				item.chainID = network.chainID;
				item.txType = network.txType as TxTypeEnum;

				return item;
			})
			.filter((x) => !!x);

		const ecosystemTokens: BridgingSettingsEcosystemTokenDto[] = [
			...skylineSettings.bridgingSettings.ecosystemTokens,
		];
		const directionConfig: {
			[key: string]: BridgingSettingsDirectionConfigDto;
		} = {};

		for (const srcChain of Object.keys(
			skylineSettings.bridgingSettings.directionConfig,
		)) {
			if (!directionConfig[srcChain]) {
				directionConfig[srcChain] = new BridgingSettingsDirectionConfigDto();
			}

			const dir = skylineSettings.bridgingSettings.directionConfig[srcChain];
			for (const dstChain of Object.keys(dir.destChain || {})) {
				if (!directionConfig[srcChain].destChain) {
					directionConfig[srcChain].destChain = {};
				}

				const tokenPairs = dir.destChain[dstChain];

				directionConfig[srcChain].destChain[dstChain] = tokenPairs.map(
					(x: BridgingSettingsTokenPairDto) => ({ ...x }),
				);
			}

			directionConfig[srcChain].tokens = Object.keys(dir.tokens).reduce(
				(
					acc: Record<number, BridgingSettingsTokenDto>,
					cv: string,
				): Record<number, BridgingSettingsTokenDto> => {
					acc[+cv] = { ...dir.tokens[+cv] };
					return acc;
				},
				{},
			);
		}

		// convert reactor
		const apexID = getCurrencyIDFromDirectionConfig(
			directionConfig,
			ChainEnum.Prime,
		);
		if (!apexID) {
			throw new Error(
				`failed to find currencyID for chain: ${ChainEnum.Prime}`,
			);
		}

		const apexEcosystemToken = ecosystemTokens.find(
			(x: BridgingSettingsEcosystemTokenDto) => x.id === apexID,
		);
		if (!apexEcosystemToken) {
			throw new Error(
				`failed to find currency ecosystem token for chain: ${ChainEnum.Prime}`,
			);
		}

		const reactorConvertedSettings: SettingsResponseDto =
			this.convertReactorSettings(apexEcosystemToken, reactorSettings);

		//just in case skyline doesn't include nexus from the start
		if (!directionConfig[ChainEnum.Nexus]) {
			directionConfig[ChainEnum.Nexus] = {
				destChain: {},
				tokens: {
					[apexID]: {
						chainSpecific: Lovelace,
						lockUnlock: true,
						isWrappedCurrency: false,
					},
				},
			};
		}

		for (const [srcChain, dstChains] of Object.entries(
			reactorSettings.bridgingSettings.allowedDirections,
		)) {
			const currencyID = getCurrencyIDFromDirectionConfig(
				directionConfig,
				srcChain,
			);
			if (!currencyID) {
				throw new Error(`failed to find currencyID for chain: ${srcChain}`);
			}

			for (const dstChain of dstChains) {
				const exReactorDestChains =
					reactorConvertedSettings.bridgingSettings.directionConfig[srcChain]
						?.destChain || {};
				const exReactorTokenPairs = exReactorDestChains[dstChain] || [];

				reactorConvertedSettings.bridgingSettings.directionConfig[
					srcChain
				].destChain = {
					...exReactorDestChains,
					[dstChain]: [
						...exReactorTokenPairs,
						{ srcTokenID: currencyID, dstTokenID: currencyID },
					],
				};

				const exDestChains = directionConfig[srcChain]?.destChain || {};
				const exTokenPairs = exDestChains[dstChain] || [];

				directionConfig[srcChain].destChain = {
					...exDestChains,
					[dstChain]: [
						...exTokenPairs,
						{ srcTokenID: currencyID, dstTokenID: currencyID },
					],
				};
			}
		}

		// layer zero
		if (isLayerZeroEnabled) {
			ecosystemTokens.push(
				{ id: lzEthID, name: 'ETH' },
				{ id: bapexID, name: 'BAP3X' },
				{ id: bnapexID, name: 'BNAP3X' },
				{ id: bnbID, name: 'BNB' },
			);

			directionConfig[ChainEnum.Base] = {
				destChain: {
					[ChainEnum.Nexus]: [{ srcTokenID: bapexID, dstTokenID: apexID }],
					[ChainEnum.BNB]: [{ srcTokenID: bapexID, dstTokenID: bnapexID }],
				},
				tokens: {
					[lzEthID]: {
						chainSpecific: Lovelace,
						lockUnlock: true,
						isWrappedCurrency: false,
					},
					[bapexID]: {
						chainSpecific:
							layerZeroChains.find((x) => x.chain === ChainEnum.Base)
								?.oftAddress || '',
						lockUnlock: false,
						isWrappedCurrency: true,
					},
				},
			};

			directionConfig[ChainEnum.BNB] = {
				destChain: {
					[ChainEnum.Nexus]: [{ srcTokenID: bnapexID, dstTokenID: apexID }],
					[ChainEnum.Base]: [{ srcTokenID: bnapexID, dstTokenID: bapexID }],
				},
				tokens: {
					[bnbID]: {
						chainSpecific: Lovelace,
						lockUnlock: true,
						isWrappedCurrency: false,
					},
					[bnapexID]: {
						chainSpecific:
							layerZeroChains.find((x) => x.chain === ChainEnum.BNB)
								?.oftAddress || '',
						lockUnlock: false,
						isWrappedCurrency: true,
					},
				},
			};

			directionConfig[ChainEnum.Nexus].destChain = {
				...directionConfig[ChainEnum.Nexus].destChain,
				[ChainEnum.Base]: [{ srcTokenID: apexID, dstTokenID: bapexID }],
				[ChainEnum.BNB]: [{ srcTokenID: apexID, dstTokenID: bnapexID }],
			};
		}

		const enabledChains = new Set<string>();
		// reactor
		reactorSettings.enabledChains.forEach((chain) => enabledChains.add(chain));
		// skyline
		skylineSettings.enabledChains.forEach((chain) => enabledChains.add(chain));
		// layer zero
		layerZeroChains.forEach((x) => enabledChains.add(x.chain));

		this.SettingsResponse = new SettingsFullResponseDto();
		this.SettingsResponse.layerZeroChains = layerZeroChains;
		this.SettingsResponse.settingsPerMode = {
			[BridgingModeEnum.Reactor]: reactorConvertedSettings,
			[BridgingModeEnum.Skyline]: skylineSettings,
		};
		this.SettingsResponse.directionConfig = directionConfig;
		this.SettingsResponse.enabledChains = Array.from(enabledChains);
		this.SettingsResponse.ecosystemTokens = ecosystemTokens;

		// After the settings are merged, because which EVM chains exist is decided
		// by them. Retried forever like the settings fetch above: the gateway is
		// the `to` of every skyline EVM withdrawal, so coming up without it would
		// mean serving an API that cannot build those transactions.
		const evmChains = evmChainsFromDirectionConfig(
			skylineSettings.bridgingSettings.directionConfig,
		);

		Logger.log(
			`resolving skyline gateway addresses for: ${evmChains.join(', ') || '(none)'}`,
		);

		await retryForever(
			() => resolveSkylineEvmAddresses(this.appConfig, evmChains),
			RETRY_DELAY_MS,
		);

		this.SettingsResponse.currencyTokens = getSkylineCurrencyTokenAddresses();

		await this.updateRouteState();

		Logger.debug(
			`settings dto ${JSON.stringify(this.SettingsResponse, undefined, ' ')}`,
		);
	}

	private convertReactorSettings = (
		apexEcosystemToken: BridgingSettingsEcosystemTokenDto,
		reactorSettings: ReactorOnlySettingsResponseDto,
	): SettingsResponseDto => {
		return {
			enabledChains: [...reactorSettings.enabledChains],
			bridgingSettings: {
				maxAmountAllowedToBridge:
					reactorSettings.bridgingSettings.maxAmountAllowedToBridge,
				maxReceiversPerBridgingRequest:
					reactorSettings.bridgingSettings.maxReceiversPerBridgingRequest,
				maxTokenAmountAllowedToBridge: '0',
				minChainFeeForBridging: {
					...reactorSettings.bridgingSettings.minChainFeeForBridging,
				},
				minChainFeeForBridgingTokens: {},
				minColCoinsAllowedToBridge: {},
				minOperationFee: {},
				minUtxoChainValue: {
					...reactorSettings.bridgingSettings.minUtxoChainValue,
				},
				minValueToBridge: reactorSettings.bridgingSettings.minValueToBridge,
				ecosystemTokens: [apexEcosystemToken],
				directionConfig: {
					[ChainEnum.Prime]: {
						destChain: {},
						tokens: {
							[apexEcosystemToken.id]: {
								chainSpecific: Lovelace,
								lockUnlock: true,
								isWrappedCurrency: false,
							},
						},
					},
					[ChainEnum.Vector]: {
						destChain: {},
						tokens: {
							[apexEcosystemToken.id]: {
								chainSpecific: Lovelace,
								lockUnlock: true,
								isWrappedCurrency: false,
							},
						},
					},
					[ChainEnum.Nexus]: {
						destChain: {},
						tokens: {
							[apexEcosystemToken.id]: {
								chainSpecific: Lovelace,
								lockUnlock: true,
								isWrappedCurrency: false,
							},
						},
					},
				},
			},
		};
	};

	private async fetchOnce<T>(url: string, apiKey: string): Promise<T> {
		const endpointUrl = url + settingsApiPath;

		Logger.debug(`axios.get: ${endpointUrl}`);

		try {
			const response = await axios.get(endpointUrl, {
				headers: {
					'X-API-KEY': apiKey,
					'Content-Type': 'application/json',
				},
			});

			Logger.debug(
				`axios.response: ${JSON.stringify(response.data, undefined, ' ')}`,
			);

			return response.data as T;
		} catch (error) {
			if (error instanceof AxiosError) {
				if (error.response) {
					throw new BadRequestException(
						error.response.data as ErrorResponseDto,
					);
				}
			}

			throw new BadRequestException();
		}
	}

	@Cron('*/30 * * * * *', { name: 'updateValidatorChangeStatus' })
	async updateValidatorChangeStatus(): Promise<void> {
		const job = this.schedulerRegistry.getCronJob(
			'updateValidatorChangeStatus',
		);
		job.stop();
		try {
			this.reactorValidatorChangeStatus = await getReactorValidatorChangeStatus(
				this.appConfig,
			);
		} catch (error) {
			Logger.error('Failed to update validator set change status.', error);
		} finally {
			job.start();

			Logger.debug('Job updateValidatorChangeStatus executed');
		}
	}

	/**
	 * Chains whose gateway was last read as paused, and those whose paused state
	 * was never read successfully, which stay unavailable until the first read.
	 */
	getPausedChains(): ChainApexBridgeEnum[] {
		return Object.values(ChainApexBridgeEnum).filter((chain) =>
			this.isChainPaused(chain),
		);
	}

	isChainPaused(chain: ChainEnum): boolean {
		return (
			hasCurrencyToken(chain) &&
			this.chainPaused.get(chain as ChainApexBridgeEnum) !== false
		);
	}

	@Cron('*/30 * * * * *', { name: 'updateRouteState' })
	async updateRouteStateJob(): Promise<void> {
		const job = this.schedulerRegistry.getCronJob('updateRouteState');
		job.stop();
		try {
			await this.updateRouteState();
		} finally {
			job.start();

			Logger.debug('Job updateRouteState executed');
		}
	}

	/** Reads `paused()` on the gateway of every chain with a currency token. */
	async updateRouteState(): Promise<void> {
		const chains = Object.values(ChainApexBridgeEnum).filter((chain) =>
			hasCurrencyToken(chain),
		);

		await Promise.all(
			chains.map(async (chain) => {
				const gateway = getSkylineGatewayAddress(chain);
				const rpcUrl = this.appConfig.rpc?.evmUrls?.find(
					(entry) => entry.chain === chain,
				)?.value;

				if (!gateway || !rpcUrl) {
					return;
				}

				try {
					this.chainPaused.set(chain, await readGatewayPaused(rpcUrl, gateway));
				} catch (error) {
					Logger.warn(
						`Failed to read paused state of ${chain}, keeping the last value: ${error}`,
					);
				}
			}),
		);
	}
}
