import { SchedulerRegistry } from '@nestjs/schedule';
import axios from 'axios';
import { Repository } from 'typeorm';
import { AppConfigService } from 'src/appConfig/appConfig.service';
import {
	BridgingModeEnum,
	ChainEnum,
	TransactionStatusEnum,
} from 'src/common/enum';
import { SettingsService } from 'src/settings/settings.service';
import { BridgeTransaction } from './bridgeTransaction.entity';
import { BridgeTransactionService } from './bridgeTransaction.service';

jest.mock('axios', () => {
	const actual = jest.requireActual<typeof import('axios')>('axios');
	return { ...actual, __esModule: true, default: { get: jest.fn() } };
});
jest.mock('src/utils/generalUtils', () => ({
	getUrlAndApiKey: () => ({ url: 'http://oracle', apiKey: 'key' }),
}));
const get = axios.get as jest.MockedFunction<typeof axios.get>;

const row = (
	id: number,
	sourceTxHash: string,
	change: Partial<BridgeTransaction> = {},
): BridgeTransaction =>
	Object.assign(new BridgeTransaction(), {
		id,
		sourceTxHash,
		originChain: ChainEnum.Bitcoin,
		destinationChain: ChainEnum.Prime,
		status: TransactionStatusEnum.Pending,
		amount: '101300',
		isRefund: false,
		isLayerZero: false,
		txRaw: '',
		bridgingMode: BridgingModeEnum.Skyline,
		createdAt: new Date(id * 1000),
		...change,
	});

/** The bridgeTransactions table, with the methods the status job uses */
const newService = (rows: BridgeTransaction[]) => {
	const table = new Map(rows.map((r) => [r.id, r]));
	const copy = (r: BridgeTransaction) =>
		Object.assign(new BridgeTransaction(), r);

	const repository = {
		find: jest.fn(({ where }: { where: { originChain: ChainEnum }[] }) =>
			Promise.resolve(
				[...table.values()]
					.filter((r) => r.originChain === where[0].originChain)
					.map(copy),
			),
		),
		findOne: jest.fn(({ where }: { where: Partial<BridgeTransaction> }) =>
			Promise.resolve(
				[...table.values()]
					.filter((r) =>
						Object.entries(where).every(
							([key, value]) => r[key as keyof BridgeTransaction] === value,
						),
					)
					.map(copy)[0] ?? null,
			),
		),
		delete: jest.fn((id: number) => Promise.resolve(table.delete(id))),
		save: jest.fn((saved: BridgeTransaction | BridgeTransaction[]) => {
			for (const r of [saved].flat()) {
				for (const other of table.values()) {
					if (other.id !== r.id && other.sourceTxHash === r.sourceTxHash) {
						return Promise.reject(new Error('duplicate sourceTxHash'));
					}
				}
				table.set(r.id, copy(r));
			}

			return Promise.resolve(saved);
		}),
		manager: {
			transaction: (run: (manager: unknown) => Promise<void>) =>
				run({ getRepository: () => repository }),
		},
	};

	const service = new BridgeTransactionService(
		repository as unknown as Repository<BridgeTransaction>,
		{} as SettingsService,
		{
			getCronJob: () => ({ stop: jest.fn(), start: jest.fn() }),
		} as unknown as SchedulerRegistry,
		{
			features: { statusUpdateModesSupported: [BridgingModeEnum.Skyline] },
			app: { isMainnet: false },
		} as unknown as AppConfigService,
	);

	return { service, rows: () => [...table.values()] };
};

/** The oracle: states of the requests it knows, and its answers to GetHasTxFailed */
const mockOracle = (
	states: Record<string, object>,
	failed: Record<string, object>,
) =>
	get.mockImplementation((url: string) => {
		const { pathname, searchParams } = new URL(url);

		return Promise.resolve({
			data: pathname.endsWith('GetMultiple')
				? states
				: failed[searchParams.get('txHash')!] ?? { failed: false },
		});
	});

describe('status of Bitcoin deposits', () => {
	beforeEach(() => get.mockReset());

	it('stays pending while the oracle does not report a failure, although it has no TTL', async () => {
		mockOracle({}, {});
		const { service, rows } = newService([row(1, 'aa')]);

		await service.updateStatuses();

		expect(rows()[0].status).toBe(TransactionStatusEnum.Pending);
		expect(get).toHaveBeenCalledWith(
			'http://oracle/api/OracleState/GetHasTxFailed?chainId=bitcoin&txHash=aa&ttl=0',
			expect.anything(),
		);
	});

	it('fails when the oracle reports a conflicting tx', async () => {
		mockOracle({}, { aa: { failed: true } });
		const { service, rows } = newService([row(1, 'aa')]);

		await service.updateStatuses();

		expect(rows()[0].status).toBe(TransactionStatusEnum.InvalidRequest);
	});

	// AD-1291: a deposit replaced with a higher fee (RBF)
	it('follows a replaced deposit to the new tx', async () => {
		mockOracle({}, { aa: { failed: false, replacedBy: 'bb' } });
		const { service, rows } = newService([row(1, 'aa')]);

		await service.updateStatuses();

		expect(rows()).toHaveLength(1);
		expect(rows()[0]).toMatchObject({
			id: 1,
			sourceTxHash: 'bb',
			status: TransactionStatusEnum.Pending,
		});
	});

	it('merges the replacement the indexer has recorded, with its new status', async () => {
		mockOracle(
			{
				bb: {
					sourceTxHash: 'bb',
					status: TransactionStatusEnum.SubmittedToBridge,
					isRefund: false,
				},
			},
			{ aa: { failed: false, replacedBy: 'bb' } },
		);
		const { service, rows } = newService([
			row(1, 'aa'),
			row(2, 'bb', { amount: '101200' }),
		]);

		await service.updateStatuses();

		expect(rows()).toHaveLength(1);
		expect(rows()[0]).toMatchObject({
			id: 1,
			createdAt: new Date(1000),
			sourceTxHash: 'bb',
			amount: '101200',
			status: TransactionStatusEnum.SubmittedToBridge,
		});
	});

	it('merges a deposit that was replaced twice', async () => {
		mockOracle(
			{},
			{
				aa: { failed: false, replacedBy: 'cc' },
				bb: { failed: false, replacedBy: 'cc' },
			},
		);
		const { service, rows } = newService([
			row(1, 'aa'),
			row(2, 'bb'),
			row(3, 'cc'),
		]);

		await service.updateStatuses();

		expect(rows().map((r) => r.sourceTxHash)).toEqual(['cc']);
	});
});
