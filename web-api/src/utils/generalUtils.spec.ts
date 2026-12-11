import { ChainEnum } from 'src/common/enum';
import {
	convertDfmToWeiByChain,
	convertWeiToDfmByChain,
	hasCurrencyToken,
	rescaleMinAmount,
} from './generalUtils';

describe('hasCurrencyToken', () => {
	it.each([
		[ChainEnum.Tempo, true],
		[ChainEnum.Nexus, false],
		[ChainEnum.Prime, false],
		[ChainEnum.Solana, false],
	])('%s -> %s', (chain, expected) => {
		expect(hasCurrencyToken(chain)).toBe(expected);
	});
});

describe('convert by chain', () => {
	it('shifts a Tempo amount by 12 like Cardano', () => {
		expect(convertDfmToWeiByChain('6000000', ChainEnum.Tempo)).toBe(
			'6000000000000000000',
		);
		expect(convertWeiToDfmByChain('6000000000000000000', ChainEnum.Tempo)).toBe(
			'6000000',
		);
		expect(convertDfmToWeiByChain('6000000', ChainEnum.Prime)).toBe(
			'6000000000000000000',
		);
	});

	it('leaves 18-decimal EVM amounts untouched', () => {
		expect(convertDfmToWeiByChain('123', ChainEnum.Nexus)).toBe('123');
		expect(convertWeiToDfmByChain('123', ChainEnum.Nexus)).toBe('123');
	});
});

describe('rescaleMinAmount', () => {
	it('scales between currency decimals', () => {
		expect(rescaleMinAmount(BigInt(5), ChainEnum.Tempo, ChainEnum.Nexus)).toBe(
			BigInt(5) * BigInt(10) ** BigInt(12),
		);
		expect(
			rescaleMinAmount(
				BigInt(7) * BigInt(10) ** BigInt(12),
				ChainEnum.Nexus,
				ChainEnum.Tempo,
			),
		).toBe(BigInt(7));
		expect(
			rescaleMinAmount(BigInt(9), ChainEnum.Nexus, ChainEnum.Polygon),
		).toBe(BigInt(9));
	});

	it('rounds a minimum up when the target has fewer decimals', () => {
		expect(
			rescaleMinAmount(
				BigInt('1500000000000001'),
				ChainEnum.Nexus,
				ChainEnum.Tempo,
			),
		).toBe(BigInt(1501));
		expect(rescaleMinAmount(BigInt(0), ChainEnum.Nexus, ChainEnum.Tempo)).toBe(
			BigInt(0),
		);
	});
});
