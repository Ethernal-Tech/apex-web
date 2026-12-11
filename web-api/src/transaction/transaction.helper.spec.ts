import Web3 from 'web3';
import { BridgingModeEnum, ChainApexBridgeEnum } from 'src/common/enum';
import { BridgingSettingsDto } from 'src/settings/settings.dto';
import { createEthBridgingTx } from './transaction.helper';
import { CreateTransactionDto } from './transaction.dto';

const GATEWAY = '0x00000000000000000000000000000000000000a1';
const WALLET = '0x00000000000000000000000000000000000000b2';
const CURRENCY_TOKEN = '0x00000000000000000000000000000000000000c3';
const WRAPPED_TOKEN = '0x00000000000000000000000000000000000000d4';
const SENDER = '0x0000000000000000000000000000000000000001';
const RECEIVER = '0x0000000000000000000000000000000000000002';

jest.mock('src/settings/utils', () => ({
	...jest.requireActual('src/settings/utils'),
	getSkylineGatewayAddress: () => GATEWAY,
	getSkylineNativeTokenWalletAddress: () => WALLET,
	getSkylineCurrencyTokenAddress: (chain: string) =>
		chain === 'tempo' ? CURRENCY_TOKEN : '',
}));

jest.mock('src/appConfig/appConfig', () => ({
	getAppConfig: () => ({ app: { isMainnet: false } }),
}));

const APPROVE_SELECTOR = new Web3().utils
	.keccak256('approve(address,uint256)')
	.slice(0, 10);

const decodeApprove = (data: string) => {
	const params = new Web3().eth.abi.decodeParameters(
		['address', 'uint256'],
		'0x' + data.slice(10),
	);
	return {
		spender: String(params[0]).toLowerCase(),
		amount: BigInt(String(params[1])),
	};
};

const settingsFor = (
	origin: ChainApexBridgeEnum,
	destination: ChainApexBridgeEnum,
): BridgingSettingsDto =>
	({
		maxAmountAllowedToBridge: '0',
		maxTokenAmountAllowedToBridge: '0',
		minValueToBridge: '0',
		minUtxoChainValue: {},
		minColCoinsAllowedToBridge: { [origin]: '0', [destination]: '0' },
		minChainFeeForBridging: { [origin]: '1000' },
		minOperationFee: { [origin]: '200' },
		directionConfig: {
			[origin]: {
				destChain: {
					[destination]: [
						{ srcTokenID: 1, dstTokenID: 11 },
						{ srcTokenID: 2, dstTokenID: 12 },
					],
				},
				tokens: {
					1: { chainSpecific: 'lovelace', lockUnlock: false },
					2: { chainSpecific: WRAPPED_TOKEN, lockUnlock: true },
				},
			},
			[destination]: {
				destChain: {},
				tokens: { 11: { chainSpecific: 'lovelace', lockUnlock: false } },
			},
		},
	}) as unknown as BridgingSettingsDto;

const dtoFor = (
	origin: ChainApexBridgeEnum,
	tokenID: number,
): CreateTransactionDto =>
	({
		senderAddress: SENDER,
		originChain: origin,
		destinationChain: ChainApexBridgeEnum.Prime,
		destinationAddress: 'addr_test1',
		amount: '5000000',
		tokenID,
	}) as CreateTransactionDto;

// Prime is not an EVM address target; use an EVM destination instead
const build = (origin: ChainApexBridgeEnum, tokenID: number) => {
	const destination = ChainApexBridgeEnum.Polygon;
	const dto = {
		...dtoFor(origin, tokenID),
		destinationChain: destination,
		destinationAddress: RECEIVER,
	};
	return createEthBridgingTx(
		dto,
		BridgingModeEnum.Skyline,
		settingsFor(origin, destination),
	);
};

describe('createEthBridgingTx approvals', () => {
	it('Tempo currency bridging approves fee, operation fee and amount to the gateway and sends no value', () => {
		const tx = build(ChainApexBridgeEnum.Tempo, 1);

		expect(tx.approvalTxs).toHaveLength(1);
		const [approval] = tx.approvalTxs;
		expect(approval.to).toBe(CURRENCY_TOKEN);
		expect(approval.from).toBe(SENDER);
		expect(approval.data.startsWith(APPROVE_SELECTOR)).toBe(true);
		expect(decodeApprove(approval.data)).toEqual({
			spender: GATEWAY,
			amount: BigInt(1000 + 200 + 5000000),
		});
		expect(BigInt(tx.bridgingTx.ethTx.value!)).toBe(BigInt(0));
		expect(tx.bridgingTx.ethTx.to).toBe(GATEWAY);
	});

	it('Tempo wrapped token approves the currency for the fees, then the token to the native token wallet', () => {
		const tx = build(ChainApexBridgeEnum.Tempo, 2);

		expect(tx.approvalTxs).toHaveLength(2);
		const [fees, token] = tx.approvalTxs;
		expect(fees.to).toBe(CURRENCY_TOKEN);
		expect(decodeApprove(fees.data)).toEqual({
			spender: GATEWAY,
			amount: BigInt(1000 + 200),
		});
		expect(token.to).toBe(WRAPPED_TOKEN);
		expect(decodeApprove(token.data)).toEqual({
			spender: WALLET,
			amount: BigInt(5000000),
		});
		expect(BigInt(tx.bridgingTx.ethTx.value!)).toBe(BigInt(0));
	});

	it.each([ChainApexBridgeEnum.Nexus, ChainApexBridgeEnum.Polygon])(
		'%s keeps the value and has no approval for currency bridging',
		(origin) => {
			const destination =
				origin === ChainApexBridgeEnum.Nexus
					? ChainApexBridgeEnum.Polygon
					: ChainApexBridgeEnum.Nexus;
			const tx = createEthBridgingTx(
				{
					...dtoFor(origin, 1),
					destinationChain: destination,
					destinationAddress: RECEIVER,
				},
				BridgingModeEnum.Skyline,
				settingsFor(origin, destination),
			);

			expect(tx.approvalTxs).toEqual([]);
			expect(BigInt(tx.bridgingTx.ethTx.value!)).toBe(
				BigInt(1000 + 200 + 5000000),
			);
		},
	);

	it('Nexus wrapped token has one approval to the native token wallet', () => {
		const tx = build(ChainApexBridgeEnum.Nexus, 2);

		expect(tx.approvalTxs).toHaveLength(1);
		expect(tx.approvalTxs[0].to).toBe(WRAPPED_TOKEN);
		expect(decodeApprove(tx.approvalTxs[0].data).spender).toBe(WALLET);
		expect(BigInt(tx.bridgingTx.ethTx.value!)).toBe(BigInt(1000 + 200));
	});
});

describe('createEthBridgingTx max amount', () => {
	// Max amounts are internal 18-decimal values; a Tempo amount has 6 decimals.
	const buildWithMax = (origin: ChainApexBridgeEnum, maxWei: string) =>
		createEthBridgingTx(
			{
				...dtoFor(origin, 1),
				destinationChain: ChainApexBridgeEnum.Polygon,
				destinationAddress: RECEIVER,
			},
			BridgingModeEnum.Skyline,
			{
				...settingsFor(origin, ChainApexBridgeEnum.Polygon),
				maxAmountAllowedToBridge: maxWei,
			} as BridgingSettingsDto,
		);

	it('rejects a Tempo amount above the max in internal units', () => {
		// 5 USD on Tempo is 5e18 internally, above a 4e18 max
		expect(() =>
			buildWithMax(ChainApexBridgeEnum.Tempo, '4000000000000000000'),
		).toThrow(/more than max allowed/);
	});

	it('accepts a Tempo amount below the max in internal units', () => {
		expect(() =>
			buildWithMax(ChainApexBridgeEnum.Tempo, '6000000000000000000'),
		).not.toThrow();
	});

	it('keeps comparing an 18-decimal chain amount as is', () => {
		expect(() => buildWithMax(ChainApexBridgeEnum.Nexus, '4999999')).toThrow(
			/more than max allowed/,
		);
		expect(() =>
			buildWithMax(ChainApexBridgeEnum.Nexus, '5000000'),
		).not.toThrow();
	});
});

describe('createEthBridgingTx min amount', () => {
	// Each chain's minimum is in its own currency unit: 6 decimals on Tempo,
	// 18 on Nexus.
	const buildWithMins = (
		origin: ChainApexBridgeEnum,
		destination: ChainApexBridgeEnum,
		minColCoins: Record<string, string>,
		amount: string,
	) =>
		createEthBridgingTx(
			{
				...dtoFor(origin, 1),
				destinationChain: destination,
				destinationAddress: RECEIVER,
				amount,
			},
			BridgingModeEnum.Skyline,
			{
				...settingsFor(origin, destination),
				minColCoinsAllowedToBridge: minColCoins,
			} as BridgingSettingsDto,
		);

	it('converts an 18-decimal destination minimum down to Tempo units', () => {
		const mins = { tempo: '0', nexus: '3000000000000' }; // 3 Tempo units
		expect(() =>
			buildWithMins(
				ChainApexBridgeEnum.Tempo,
				ChainApexBridgeEnum.Nexus,
				mins,
				'2',
			),
		).toThrow(/less than minimum: 3$/);
		expect(() =>
			buildWithMins(
				ChainApexBridgeEnum.Tempo,
				ChainApexBridgeEnum.Nexus,
				mins,
				'3',
			),
		).not.toThrow();
	});

	it('converts a Tempo destination minimum up to 18 decimals', () => {
		const mins = { nexus: '0', tempo: '2500000' }; // 2.5 USD
		expect(() =>
			buildWithMins(
				ChainApexBridgeEnum.Nexus,
				ChainApexBridgeEnum.Tempo,
				mins,
				'2499999999999999999',
			),
		).toThrow(/less than minimum: 2500000000000000000$/);
		expect(() =>
			buildWithMins(
				ChainApexBridgeEnum.Nexus,
				ChainApexBridgeEnum.Tempo,
				mins,
				'2500000000000000000',
			),
		).not.toThrow();
	});
});
