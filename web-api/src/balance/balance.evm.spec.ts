import { BadRequestException } from '@nestjs/common';
import Web3 from 'web3';
import { fetchEvmAddressBalance } from './balance.evm';

jest.mock('web3', () => ({ __esModule: true, default: jest.fn() }));

const getBalance = jest.fn();
const call = jest.fn();
const balanceOf = jest.fn();
const contract = jest.fn();

describe('fetchEvmAddressBalance', () => {
	beforeEach(() => {
		jest.resetAllMocks();
		call.mockResolvedValue('0');
		balanceOf.mockReturnValue({ call });
		contract.mockImplementation(() => ({ methods: { balanceOf } }));
		(Web3 as unknown as jest.Mock).mockImplementation(() => ({
			eth: { getBalance, Contract: contract },
		}));
	});

	it('reads the native coin with getBalance when there is no currency token', async () => {
		getBalance.mockResolvedValue(BigInt(1500));

		const result = await fetchEvmAddressBalance('http://rpc', '0xowner', [], 1);

		expect(result).toEqual({ amount: '1500', tokens: [] });
		expect(getBalance).toHaveBeenCalledWith('0xowner');
		expect(contract).not.toHaveBeenCalled();
	});

	it('reads the currency token with balanceOf and never getBalance', async () => {
		call.mockResolvedValue(BigInt(2500000));

		const result = await fetchEvmAddressBalance(
			'http://rpc',
			'0xowner',
			[],
			1,
			'0xcurrency',
		);

		expect(result).toEqual({ amount: '2500000', tokens: [] });
		expect(contract).toHaveBeenCalledWith(expect.anything(), '0xcurrency');
		expect(balanceOf).toHaveBeenCalledWith('0xowner');
		expect(getBalance).not.toHaveBeenCalled();
	});

	it('reports a token whose balanceOf fails as zero', async () => {
		call
			.mockResolvedValueOnce(BigInt(7))
			.mockRejectedValueOnce(new Error('revert'));

		const result = await fetchEvmAddressBalance(
			'http://rpc',
			'0xowner',
			['0xtoken'],
			1,
			'0xcurrency',
		);

		expect(result).toEqual({
			amount: '7',
			tokens: [{ unit: '0xtoken', amount: '0' }],
		});
	});

	it('maps a failed currency read to a bad request', async () => {
		call.mockRejectedValue(new Error('rpc down'));

		await expect(
			fetchEvmAddressBalance('http://rpc', '0xowner', [], 1, '0xcurrency'),
		).rejects.toBeInstanceOf(BadRequestException);
	});
});
