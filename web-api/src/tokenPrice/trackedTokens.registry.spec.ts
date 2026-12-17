import { PriceProviderEnum } from './tokenPrice.config';
import { parseTrackedTokens } from './trackedTokens.registry';

describe('parseTrackedTokens fixedUsd', () => {
	const ids = { [PriceProviderEnum.CoinGecko]: 'cardano' };

	it('keeps a valid fixedUsd', () => {
		const [token] = parseTrackedTokens([{ symbol: 'ada', ids, fixedUsd: 2 }]);

		expect(token.fixedUsd).toBe(2);
	});

	it('leaves fixedUsd out when it is not set', () => {
		const [token] = parseTrackedTokens([{ symbol: 'ada', ids }]);

		expect('fixedUsd' in token).toBe(false);
	});

	it.each([
		['zero', 0],
		['negative', -1],
		['a string', '1'],
		['NaN', NaN],
		['infinite', Infinity],
	])('rejects fixedUsd that is %s', (_name, fixedUsd) => {
		expect(() =>
			parseTrackedTokens([{ symbol: 'usd', ids, fixedUsd }]),
		).toThrow('"fixedUsd" must be a positive number');
	});

	it('does not require ids when fixedUsd is set', () => {
		const [token] = parseTrackedTokens([{ symbol: 'usd', fixedUsd: 1 }]);

		expect(token).toMatchObject({ symbol: 'USD', ids: {}, fixedUsd: 1 });
		expect(
			parseTrackedTokens([{ symbol: 'usd', ids: {}, fixedUsd: 1 }]),
		).toHaveLength(1);
	});

	it('requires ids when fixedUsd is not set', () => {
		expect(() => parseTrackedTokens([{ symbol: 'ada' }])).toThrow(
			'"ids" must be an object',
		);
		expect(() => parseTrackedTokens([{ symbol: 'ada', ids: {} }])).toThrow(
			'needs at least one known provider id',
		);
	});
});
