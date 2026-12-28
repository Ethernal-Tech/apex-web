import { ValidationPipe } from '@nestjs/common';
import { Repository } from 'typeorm';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { AppConfigService } from 'src/appConfig/appConfig.service';
import { BridgeTransaction } from 'src/bridgeTransaction/bridgeTransaction.entity';
import { ChainApexBridgeEnum } from 'src/common/enum';
import { SettingsService } from 'src/settings/settings.service';
import {
	CreateBitcoinTransactionDto,
	CreateTransactionDto,
	SubmitBitcoinTransactionDto,
} from './transaction.dto';
import { TransactionService } from './transaction.service';

jest.mock('axios', () => {
	const actual = jest.requireActual<typeof import('axios')>('axios');
	return { ...actual, __esModule: true, default: { post: jest.fn() } };
});
jest.mock('src/appConfig/appConfig', () => ({
	getAppConfig: () => ({
		app: { isMainnet: false },
		cardanoSkylineApiUrl: 'http://cardano-api',
	}),
}));
jest.mock('src/settings/gatewayAddresses.helper', () => ({
	getSkylineEvmAddresses: () => ({
		nexus: {
			gateway: '0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9',
			nativeTokenWallet: '0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9',
		},
	}),
}));
const post = axios.post as jest.MockedFunction<typeof axios.post>;

const BTC = 20;
const WRAPPED_BTC = 21;
const SENDER = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const EVM_ADDRESS = '0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9';
const SATS = BigInt(10) ** BigInt(10);

const skyline = () => ({
	minChainFeeForBridging: { bitcoin: '1000', nexus: '5' },
	minOperationFee: { bitcoin: '300', nexus: '0' },
	minColCoinsAllowedToBridge: { bitcoin: '200', nexus: '1' },
	maxAmountAllowedToBridge: '0',
	maxTokenAmountAllowedToBridge: '0',
	bitcoinMaxAmountAllowedToBridgeSats: { bitcoin: 150_000 } as
		| Record<string, number>
		| undefined,
	directionConfig: {
		bitcoin: {
			destChain: {
				nexus: [{ srcTokenID: BTC, dstTokenID: WRAPPED_BTC }],
			},
			tokens: { [BTC]: { chainSpecific: 'btc', lockUnlock: true } },
		},
		nexus: {
			destChain: {
				bitcoin: [
					{ srcTokenID: WRAPPED_BTC, dstTokenID: BTC },
					{ srcTokenID: 1, dstTokenID: BTC },
				],
			},
			tokens: {
				1: { chainSpecific: 'lovelace', lockUnlock: true },
				[WRAPPED_BTC]: { chainSpecific: EVM_ADDRESS, isWrappedCurrency: true },
			},
		},
	},
});

const newService = (settings = skyline()) =>
	new TransactionService(
		{} as Repository<BridgeTransaction>,
		{
			SettingsResponse: {
				enabledChains: ['bitcoin', 'nexus'],
				directionConfig: settings.directionConfig,
				layerZeroChains: [],
				settingsPerMode: {
					reactor: { bridgingSettings: { directionConfig: {} } },
					skyline: { bridgingSettings: settings },
				},
			},
		} as unknown as SettingsService,
		{} as AppConfigService,
	);

const deposit = (
	change: Partial<CreateBitcoinTransactionDto> = {},
): CreateBitcoinTransactionDto => ({
	senderAddress: SENDER,
	senderPublicKey: 'ab'.repeat(33),
	originChain: ChainApexBridgeEnum.Bitcoin,
	destinationChain: ChainApexBridgeEnum.Nexus,
	destinationAddress: EVM_ADDRESS,
	amount: '100000',
	tokenID: BTC,
	skipUtxos: [{ hash: '11'.repeat(32), index: 2 }],
	...change,
});

describe('Bitcoin deposits', () => {
	beforeEach(() => {
		post.mockReset();
		post.mockResolvedValue({ data: { ok: true } });
	});

	it.each([
		['createBitcoin', 'CreateBitcoinBridgingTx'],
		['getBitcoinTxFee', 'GetBitcoinBridgingTxFee'],
	] as const)('%s proxies to cardano-api', async (method, path) => {
		await expect(newService()[method](deposit())).resolves.toEqual({
			ok: true,
		});

		expect(post).toHaveBeenCalledWith(
			`http://cardano-api/api/CardanoTx/${path}`,
			{
				senderAddr: SENDER,
				senderPublicKey: 'ab'.repeat(33),
				sourceChainId: 'bitcoin',
				destinationChainId: 'nexus',
				transactions: [{ addr: EVM_ADDRESS, amount: 100000, tokenID: BTC }],
				bridgingFee: undefined,
				operationFee: undefined,
				skipUtxos: [{ hash: '11'.repeat(32), index: 2 }],
			},
			expect.anything(),
		);
	});

	it.each([
		[
			'another source chain',
			{
				originChain: ChainApexBridgeEnum.Nexus,
				destinationChain: ChainApexBridgeEnum.Bitcoin,
			},
			'not Bitcoin chain',
		],
		['an unknown token', { tokenID: 99 }, 'not supported'],
		['a low bridging fee', { bridgingFee: '999' }, 'Bridging fee'],
		['a low operation fee', { operationFee: '299' }, 'Operation fee'],
		[
			'the EVM zero address',
			{ destinationAddress: '0x' + '0'.repeat(40) },
			'Zero address',
		],
	])('rejects %s without calling cardano-api', async (_, change, message) => {
		await expect(newService().createBitcoin(deposit(change))).rejects.toThrow(
			message,
		);
		expect(post).not.toHaveBeenCalled();
	});

	it('submits the signed PSBT and passes an error of cardano-api on', async () => {
		await newService().submitBitcoin({ psbt: 'cHNidP8=' });

		expect(post).toHaveBeenCalledWith(
			'http://cardano-api/api/Bitcoin/SubmitTx',
			{ chainId: 'bitcoin', psbt: 'cHNidP8=' },
			expect.anything(),
		);

		post.mockRejectedValue(
			new AxiosError('fail', '400', undefined, undefined, {
				status: 400,
				statusText: 'Bad Request',
				headers: {},
				config: { headers: new AxiosHeaders() },
				data: { err: 'not a bridging tx' },
			}),
		);

		await expect(
			newService().submitBitcoin({ psbt: 'cHNidP8=' }),
		).rejects.toMatchObject({
			status: 400,
			response: { err: 'not a bridging tx' },
		});
	});

	it('does not call a submit refused if the tx may have been broadcast', async () => {
		const serverError = new AxiosError('fail', '500', undefined, undefined, {
			status: 500,
			statusText: 'Internal Server Error',
			headers: {},
			config: { headers: new AxiosHeaders() },
			data: { err: 'failed to submit tx: timeout' },
		});

		for (const error of [
			serverError,
			new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED'),
			new Error('socket hang up'),
		]) {
			post.mockRejectedValueOnce(error);
			await expect(
				newService().submitBitcoin({ psbt: 'cHNidP8=' }),
			).rejects.toMatchObject({ status: 502 });
		}
	});
});

describe('Bitcoin request validation', () => {
	const validate = (metatype: new () => object, value: object) =>
		new ValidationPipe().transform(value, { type: 'body', metatype });

	it.each([
		['a complete request', {}, true],
		[
			'no optional fields',
			{ senderPublicKey: undefined, skipUtxos: undefined },
			true,
		],
		['an x-only public key', { senderPublicKey: 'ab'.repeat(32) }, true],
		['a public key of a wrong length', { senderPublicKey: 'abcd' }, false],
		['an invalid utxo hash', { skipUtxos: [{ hash: 'zz', index: 0 }] }, false],
		[
			'a negative utxo index',
			{ skipUtxos: [{ hash: '11'.repeat(32), index: -1 }] },
			false,
		],
		['utxos that are not a list', { skipUtxos: 'x' }, false],
	])('%s', async (_, change, valid) => {
		const result = validate(
			CreateBitcoinTransactionDto,
			deposit(change as Partial<CreateBitcoinTransactionDto>),
		);

		if (valid) {
			await expect(result).resolves.toBeDefined();
		} else {
			await expect(result).rejects.toMatchObject({ status: 400 });
		}
	});

	it('requires the PSBT', async () => {
		await expect(
			validate(SubmitBitcoinTransactionDto, { psbt: '' }),
		).rejects.toMatchObject({ status: 400 });
	});
});

describe('EVM to Bitcoin', () => {
	const payout = (
		change: Partial<CreateTransactionDto> = {},
	): CreateTransactionDto => ({
		senderAddress: EVM_ADDRESS,
		originChain: ChainApexBridgeEnum.Nexus,
		destinationChain: ChainApexBridgeEnum.Bitcoin,
		destinationAddress: SENDER,
		amount: (BigInt(100_000) * SATS).toString(),
		tokenID: WRAPPED_BTC,
		...change,
	});

	const amount = (sats: number) => ({
		amount: (BigInt(sats) * SATS).toString(),
	});

	it.each([
		['a payout', {}],
		['the lowest amount of the address type', amount(294)],
		['the highest amount', amount(150_000)],
	])('creates %s', (_, change) => {
		expect(
			newService().createEth(payout(change)).bridgingTx.ethTx.data,
		).toMatch(/^0x/);
	});

	it.each([
		['the currency of the source', { tokenID: 1 }, 'Only wrapped bitcoin'],
		[
			'an address of another network',
			{ destinationAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' },
			'Invalid Bitcoin destination address',
		],
		[
			'a part of a satoshi',
			{ amount: (BigInt(100_000) * SATS + BigInt(1)).toString() },
			'whole number of satoshis',
		],
		['dust', amount(293), 'can receive'],
		['more than the maximum', amount(150_001), 'more than max allowed'],
	])('rejects %s', (_, change, message) => {
		expect(() => newService().createEth(payout(change))).toThrow(message);
	});

	it('rejects an amount below the minimum of Bitcoin', () => {
		const settings = skyline();
		settings.minColCoinsAllowedToBridge.bitcoin = '1000';

		expect(() => newService(settings).createEth(payout(amount(999)))).toThrow(
			'less than minimum',
		);
	});

	it('rejects a payout if there is no maximum in the settings', () => {
		const settings = skyline();
		settings.bitcoinMaxAmountAllowedToBridgeSats = undefined;

		expect(() => newService(settings).createEth(payout())).toThrow(
			'No maximum amount',
		);
	});
});
