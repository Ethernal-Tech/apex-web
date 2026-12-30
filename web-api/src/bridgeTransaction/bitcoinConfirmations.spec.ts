import axios from 'axios';
import { Repository } from 'typeorm';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AppConfigService } from 'src/appConfig/appConfig.service';
import { ChainEnum, TransactionStatusEnum } from 'src/common/enum';
import { SettingsService } from 'src/settings/settings.service';
import { BridgeTransaction } from './bridgeTransaction.entity';
import { BridgeTransactionService } from './bridgeTransaction.service';

jest.mock('axios');
jest.mock('src/utils/generalUtils', () => ({
	...jest.requireActual<object>('src/utils/generalUtils'),
	getUrlAndApiKey: () => ({ url: 'http://cardano-api/', apiKey: 'key' }),
}));

const get = axios.get as jest.Mock;

const getTransfer = (fields: Partial<BridgeTransaction>) => {
	const entity = Object.assign(new BridgeTransaction(), {
		id: 1,
		originChain: ChainEnum.Bitcoin,
		status: TransactionStatusEnum.Pending,
		sourceTxHash: 'aa',
		...fields,
	});

	return new BridgeTransactionService(
		{
			findOne: () => Promise.resolve(entity),
		} as unknown as Repository<BridgeTransaction>,
		{} as SettingsService,
		{} as SchedulerRegistry,
		{} as AppConfigService,
	).get(1);
};

describe('confirmations of a transfer from Bitcoin', () => {
	beforeEach(() => get.mockReset());

	it.each([
		TransactionStatusEnum.Pending,
		TransactionStatusEnum.DiscoveredOnSource,
	])('are returned while it is %s', async (status) => {
		get.mockResolvedValue({ data: { confirmations: 3 } });

		expect((await getTransfer({ status })).sourceConfirmations).toBe(3);
		expect(get).toHaveBeenCalledWith(
			'http://cardano-api/api/Bitcoin/GetTxConfirmations?chainId=bitcoin&txHash=aa',
			expect.anything(),
		);
	});

	it('do not fail the request when they are not available', async () => {
		get.mockRejectedValue(new Error('timeout'));

		const transfer = await getTransfer({});
		expect(transfer.id).toBe(1);
		expect(transfer.sourceConfirmations).toBeUndefined();
	});

	it.each([
		{ originChain: ChainEnum.Vector },
		{ status: TransactionStatusEnum.SubmittedToBridge },
		{ status: TransactionStatusEnum.ExecutedOnDestination },
	])('are not asked for: %j', async (fields) => {
		expect((await getTransfer(fields)).sourceConfirmations).toBeUndefined();
		expect(get).not.toHaveBeenCalled();
	});
});
