import { BadRequestException } from '@nestjs/common';
import { ChainEnum } from 'src/common/enum';
import { getSkylineCurrencyTokenAddress } from 'src/settings/utils';
import { BalanceService } from './balance.service';
import { fetchEvmAddressBalance } from './balance.evm';

jest.mock('./balance.evm', () => ({ fetchEvmAddressBalance: jest.fn() }));
jest.mock('src/settings/utils', () => ({
	getSkylineCurrencyTokenAddress: jest.fn(),
}));

const fetchEvm = fetchEvmAddressBalance as jest.Mock;
const currencyTokenOf = getSkylineCurrencyTokenAddress as jest.Mock;

const ADDRESS = '0x1111111111111111111111111111111111111111';

describe('BalanceService EVM balance', () => {
	let service: BalanceService;

	beforeEach(() => {
		jest.resetAllMocks();
		fetchEvm.mockResolvedValue({ amount: '1', tokens: [] });
		service = new BalanceService({
			app: { isMainnet: false },
			rpc: {
				evmUrls: [
					{ chain: 'tempo', value: 'http://tempo-rpc' },
					{ chain: 'nexus', value: 'http://nexus-rpc' },
				],
			},
		} as any);
	});

	it('passes the currency token of Tempo so its balance is not read with getBalance', async () => {
		currencyTokenOf.mockReturnValue('0xcurrency');

		const result = await service.getAddressBalance(ChainEnum.Tempo, ADDRESS);

		expect(currencyTokenOf).toHaveBeenCalledWith(ChainEnum.Tempo);
		expect(fetchEvm).toHaveBeenCalledWith(
			'http://tempo-rpc',
			ADDRESS,
			[],
			expect.any(Number),
			'0xcurrency',
		);
		expect(result).toEqual({
			chain: ChainEnum.Tempo,
			address: ADDRESS,
			amount: '1',
			tokens: [],
		});
	});

	it('rejects Tempo with a bad request when its currency token is not resolved', async () => {
		currencyTokenOf.mockReturnValue('');

		await expect(
			service.getAddressBalance(ChainEnum.Tempo, ADDRESS),
		).rejects.toBeInstanceOf(BadRequestException);
		expect(fetchEvm).not.toHaveBeenCalled();
	});

	it('leaves the currency token out for another EVM chain', async () => {
		await service.getAddressBalance(ChainEnum.Nexus, ADDRESS);

		expect(currencyTokenOf).not.toHaveBeenCalled();
		expect(fetchEvm).toHaveBeenCalledWith(
			'http://nexus-rpc',
			ADDRESS,
			[],
			expect.any(Number),
			undefined,
		);
	});
});
