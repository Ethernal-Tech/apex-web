import Web3 from 'web3';
import {
	CURRENCY_TOKEN_SELECTOR,
	getSkylineEvmAddresses,
	PAUSED_SELECTOR,
	readGatewayPaused,
	resolveSkylineEvmAddresses,
} from './gatewayAddresses.helper';
import { ethCall, ethCallAddress } from 'src/utils/evmRpc';
import { getBridgingAddresses } from './bridgingAddresses.helper';

jest.mock('src/utils/evmRpc', () => ({
	...jest.requireActual('src/utils/evmRpc'),
	ethCall: jest.fn(),
	ethCallAddress: jest.fn(),
}));
jest.mock('./bridgingAddresses.helper', () => ({
	getBridgingAddresses: jest.fn(),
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

describe('resolveSkylineEvmAddresses currency token', () => {
	const GATEWAY = '0x1111111111111111111111111111111111111111';
	const OTHER = '0x2222222222222222222222222222222222222222';
	const CURRENCY = '0x3333333333333333333333333333333333333333';
	const appConfig = {
		cardanoSkylineApiUrl: 'http://cardano-api',
		rpc: {
			evmUrls: [
				{ chain: 'tempo', value: 'http://tempo-rpc' },
				{ chain: 'nexus', value: 'http://nexus-rpc' },
			],
		},
	} as any;

	beforeEach(() => {
		jest.resetAllMocks();
		(getBridgingAddresses as jest.Mock).mockResolvedValue([GATEWAY]);
		(ethCallAddress as jest.Mock).mockImplementation(
			(_rpc: string, _to: string, selector: string) =>
				Promise.resolve(
					selector === CURRENCY_TOKEN_SELECTOR ? CURRENCY : OTHER,
				),
		);
	});

	const currencyTokenReads = () =>
		(ethCallAddress as jest.Mock).mock.calls.filter(
			([, , selector]) => selector === CURRENCY_TOKEN_SELECTOR,
		);

	it('reads currencyToken() from the gateway of Tempo only', async () => {
		await resolveSkylineEvmAddresses(appConfig, ['tempo', 'nexus']);

		expect(currencyTokenReads()).toEqual([
			['http://tempo-rpc', GATEWAY, CURRENCY_TOKEN_SELECTOR],
		]);
		expect(getSkylineEvmAddresses().tempo.currencyToken).toBe(CURRENCY);
		expect(getSkylineEvmAddresses().nexus.currencyToken).toBeUndefined();
	});
});
