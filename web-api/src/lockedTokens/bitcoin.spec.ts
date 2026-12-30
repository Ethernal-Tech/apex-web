import axios from 'axios';
import { Cache } from 'cache-manager';
import { AppConfigService } from 'src/appConfig/appConfig.service';
import { BalanceService } from 'src/balance/balance.service';
import { ChainEnum } from 'src/common/enum';
import { mapIndexedTxToEntityFields } from 'src/indexedTx/indexedTx.helper';
import { SettingsFullResponseDto } from 'src/settings/settings.dto';
import { SettingsService } from 'src/settings/settings.service';
import { getCurrencyIDFromDirectionConfig } from 'src/settings/utils';
import { buildTokenClasses } from 'src/tokenPrice/tokenMapping';
import { MultiChainTvlService } from './multiChainTvl.service';

jest.mock('axios', () => {
	const actual = jest.requireActual<typeof import('axios')>('axios');
	return { ...actual, __esModule: true, default: { get: jest.fn() } };
});
const get = axios.get as jest.MockedFunction<typeof axios.get>;

const ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

const directionConfig = {
	bitcoin: {
		destChain: { prime: [{ srcTokenID: 20, dstTokenID: 21 }] },
		tokens: {
			20: { chainSpecific: 'btc', lockUnlock: true, isWrappedCurrency: false },
		},
	},
	prime: {
		destChain: { bitcoin: [{ srcTokenID: 21, dstTokenID: 20 }] },
		tokens: {
			1: {
				chainSpecific: 'lovelace',
				lockUnlock: true,
				isWrappedCurrency: false,
			},
			// a token that is only called like the currency of Bitcoin
			21: { chainSpecific: 'btc', lockUnlock: false, isWrappedCurrency: true },
		},
	},
};

const appConfig = {
	cardanoSkylineApiUrl: 'http://cardano-api',
	app: { isMainnet: false },
} as unknown as AppConfigService;

describe('Bitcoin amounts', () => {
	beforeEach(() => {
		get.mockReset();
		get.mockImplementation((url: string) =>
			Promise.resolve({
				data: url.includes('GetBridgingAddresses')
					? { addresses: ['bridge1', 'bridge2'] }
					: { amount: '150000099', pendingAmount: '5' },
			}),
		);
	});

	it('finds the currency by the name the chain uses', () => {
		expect(getCurrencyIDFromDirectionConfig(directionConfig, 'bitcoin')).toBe(
			20,
		);
		expect(getCurrencyIDFromDirectionConfig(directionConfig, 'prime')).toBe(1);
	});

	it('prices the wrapped bitcoin as bitcoin', () => {
		const classes = buildTokenClasses(directionConfig, [
			{ id: 20, name: 'BTC' },
		]);

		expect(
			classes
				.find((c) => c.canonicalTokenID === 20)
				?.members.map((m) => m.tokenID),
		).toEqual([20, 21]);
	});

	it('counts the confirmed bitcoins of every bridging address as locked', async () => {
		const cache = { get: jest.fn(), set: jest.fn() } as unknown as Cache;
		const service = new MultiChainTvlService(
			cache,
			...([
				{
					SettingsResponse: {
						directionConfig: { bitcoin: directionConfig.bitcoin },
					} as unknown as SettingsFullResponseDto,
				} as SettingsService,
				appConfig,
			] as const),
		);

		// 1.50000099 BTC in 6 decimals
		await expect(service.getLockedTokens()).resolves.toEqual({
			chains: { bitcoin: { 20: { bridge1: '1500000', bridge2: '1500000' } } },
			errors: {},
		});
	});

	it('returns the confirmed and the pending balance of an address', async () => {
		const service = new BalanceService(appConfig);

		await expect(
			service.getAddressBalance('bitcoin', ADDRESS),
		).resolves.toEqual({
			chain: 'bitcoin',
			address: ADDRESS,
			amount: '150000099',
			pendingAmount: '5',
			tokens: [],
		});
		expect(get).toHaveBeenCalledWith(
			`http://cardano-api/api/Bitcoin/GetBalance?chainId=bitcoin&address=${ADDRESS}`,
			expect.anything(),
		);

		await expect(
			service.getAddressBalance('bitcoin', 'addr_test1'),
		).rejects.toMatchObject({ status: 400 });
	});

	it('records an indexed deposit in satoshis', () => {
		expect(
			mapIndexedTxToEntityFields(
				{
					seq: 1,
					originChainId: 'bitcoin',
					txHash: 'aa',
					destinationChainId: 'prime',
					senderAddr: ADDRESS,
					receivers: [{ address: 'addr_test1', amount: '100000', tokenID: 20 }],
					bridgingFee: '1000',
					operationFee: '300',
					value: '101300',
					blockNumber: 5,
					blockHash: '',
					ttl: 0,
					indexedAt: '2026-12-24T01:00:00Z',
				},
				directionConfig,
			),
		).toMatchObject({
			originChain: ChainEnum.Bitcoin,
			amount: '101300',
			amountWei: '1013000000000000',
			nativeTokenAmount: '0',
			tokenID: 0,
		});
	});
});
