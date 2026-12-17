import { ChainEnum } from 'src/common/enum';
import { getSkylineCurrencyTokenAddress } from 'src/settings/utils';
import { MultiChainTvlService } from './multiChainTvl.service';
import { readErc20Balance, readEvmCurrencyBalance } from './evmBalance.helper';

jest.mock('./evmBalance.helper', () => ({
	readErc20Balance: jest.fn(),
	readErc20Decimals: jest.fn(),
	readEvmCurrencyBalance: jest.fn(),
}));
jest.mock('src/settings/utils', () => ({
	...jest.requireActual('src/settings/utils'),
	getSkylineCurrencyTokenAddress: jest.fn(),
}));

const erc20Balance = readErc20Balance as jest.Mock;
const nativeBalance = readEvmCurrencyBalance as jest.Mock;
const currencyTokenOf = getSkylineCurrencyTokenAddress as jest.Mock;

const HOLDER = '0x2222222222222222222222222222222222222222';
const CURRENCY: { tokenID: string; chainSpecific: string; isCurrency: true } = {
	tokenID: '1',
	chainSpecific: 'lovelace',
	isCurrency: true,
};

describe('MultiChainTvlService currency balance', () => {
	let service: MultiChainTvlService;

	const read = (chain: ChainEnum) => {
		const errors: Record<string, string> = {};
		return (service as any)
			.readEvmChain(chain, 'http://rpc', HOLDER, [CURRENCY], errors)
			.then((result: unknown) => ({ result, errors }));
	};

	beforeEach(() => {
		jest.resetAllMocks();
		service = new MultiChainTvlService({} as any, {} as any, {} as any);
	});

	it('reads the Tempo currency token with balanceOf and scales it by 6 decimals', async () => {
		currencyTokenOf.mockReturnValue('0xcurrency');
		erc20Balance.mockResolvedValue(BigInt(2500000));

		const { result, errors } = await read(ChainEnum.Tempo);

		expect(erc20Balance).toHaveBeenCalledWith(
			'http://rpc',
			'0xcurrency',
			HOLDER,
		);
		expect(nativeBalance).not.toHaveBeenCalled();
		expect(result).toEqual({ '1': { [HOLDER]: '2500000' } });
		expect(errors).toEqual({});
	});

	it('reports an error when the Tempo currency token is not resolved', async () => {
		currencyTokenOf.mockReturnValue('');

		const { result, errors } = await read(ChainEnum.Tempo);

		expect(result).toEqual({});
		expect(errors['tempo/1']).toMatch(
			'currency token of tempo is not resolved',
		);
		expect(erc20Balance).not.toHaveBeenCalled();
	});

	it('keeps reading the native coin of another EVM chain, scaled by 18 decimals', async () => {
		nativeBalance.mockResolvedValue(BigInt(3) * BigInt(10) ** BigInt(18));

		const { result } = await read(ChainEnum.Nexus);

		expect(nativeBalance).toHaveBeenCalledWith('http://rpc', HOLDER);
		expect(currencyTokenOf).not.toHaveBeenCalled();
		expect(erc20Balance).not.toHaveBeenCalled();
		expect(result).toEqual({ '1': { [HOLDER]: '3000000' } });
	});
});
