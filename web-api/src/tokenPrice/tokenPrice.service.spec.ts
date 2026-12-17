import { PriceProviderEnum, TrackedToken } from './tokenPrice.config';
import { TokenPriceService } from './tokenPrice.service';

describe('TokenPriceService refreshPrices', () => {
	const ada: TrackedToken = {
		symbol: 'ADA',
		ids: { [PriceProviderEnum.CoinGecko]: 'cardano' },
	};
	const usd: TrackedToken = { symbol: 'USD', fixedUsd: 1, ids: {} };

	const fetchPrices = jest.fn();

	const build = (tokens: TrackedToken[]) =>
		new TokenPriceService(
			{} as any,
			{
				prices: { providerOrder: [PriceProviderEnum.CoinGecko] },
			} as any,
			{ getTokens: () => tokens } as any,
			{ SettingsResponse: undefined } as any,
			{ name: PriceProviderEnum.CoinGecko, fetchPrices } as any,
			{ name: PriceProviderEnum.DefiLlama, fetchPrices: jest.fn() } as any,
		);

	beforeEach(() => {
		fetchPrices.mockReset();
		fetchPrices.mockResolvedValue({});
	});

	it('prices a fixedUsd token at its constant without asking a provider', async () => {
		const service = build([usd]);

		await service.refreshPrices();

		expect(fetchPrices).not.toHaveBeenCalled();
		expect(service.getPrice('usd')).toMatchObject({
			symbol: 'USD',
			priceUsd: 1,
			source: PriceProviderEnum.Fixed,
		});
	});

	it('asks providers only for the tokens without a fixed price', async () => {
		fetchPrices.mockResolvedValue({ ADA: 0.5 });
		const service = build([usd, ada]);

		await service.refreshPrices();

		expect(fetchPrices).toHaveBeenCalledTimes(1);
		expect(fetchPrices).toHaveBeenCalledWith([ada]);
		expect(service.getPriceUsd('USD')).toBe(1);
		expect(service.getPriceUsd('ADA')).toBe(0.5);
	});
});
