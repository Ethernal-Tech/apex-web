import Web3 from 'web3';
import {
	CURRENCY_TOKEN_SELECTOR,
	PAUSED_SELECTOR,
	readGatewayPaused,
} from './gatewayAddresses.helper';
import { ethCall } from 'src/utils/evmRpc';

jest.mock('src/utils/evmRpc', () => ({
	...jest.requireActual('src/utils/evmRpc'),
	ethCall: jest.fn(),
}));

const selectorOf = (signature: string) =>
	Web3.utils.keccak256(signature).slice(0, 10);

describe('gateway selectors', () => {
	it('currencyToken() selector is the first 4 bytes of its keccak256', () => {
		expect(CURRENCY_TOKEN_SELECTOR).toBe(selectorOf('currencyToken()'));
	});

	it('paused() selector is the first 4 bytes of its keccak256', () => {
		expect(PAUSED_SELECTOR).toBe(selectorOf('paused()'));
	});
});

describe('readGatewayPaused', () => {
	const word = (value: number) => '0x' + value.toString(16).padStart(64, '0');

	it('maps the returned word to a boolean and calls paused()', async () => {
		(ethCall as jest.Mock).mockResolvedValueOnce(word(1));
		await expect(readGatewayPaused('http://rpc', '0xgw')).resolves.toBe(true);
		expect(ethCall).toHaveBeenCalledWith('http://rpc', 'eth_call', [
			{ to: '0xgw', data: PAUSED_SELECTOR },
			'latest',
		]);

		(ethCall as jest.Mock).mockResolvedValueOnce(word(0));
		await expect(readGatewayPaused('http://rpc', '0xgw')).resolves.toBe(false);
	});
});
