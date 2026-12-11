import { ChainApexBridgeEnum } from 'src/common/enum';
import { SettingsService } from './settings.service';
import { readGatewayPaused } from './gatewayAddresses.helper';

jest.mock('./gatewayAddresses.helper', () => ({
	...jest.requireActual('./gatewayAddresses.helper'),
	readGatewayPaused: jest.fn(),
}));

jest.mock('./utils', () => ({
	...jest.requireActual('./utils'),
	getSkylineGatewayAddress: (chain: string) =>
		chain === 'tempo' ? '0xgateway' : '',
}));

const readPaused = readGatewayPaused as jest.Mock;

describe('SettingsService route state', () => {
	let service: SettingsService;
	const job = { stop: jest.fn(), start: jest.fn() };

	beforeEach(() => {
		jest.clearAllMocks();
		service = new SettingsService(
			{ getCronJob: jest.fn().mockReturnValue(job) } as any,
			{
				rpc: { evmUrls: [{ chain: 'tempo', value: 'http://tempo-rpc' }] },
			} as any,
		);
	});

	it('is empty and available before anything was read', () => {
		expect(service.getPausedChains()).toEqual([]);
		expect(service.isChainPaused(ChainApexBridgeEnum.Tempo)).toBe(false);
	});

	it('maps paused() true and false to the paused chains', async () => {
		readPaused.mockResolvedValueOnce(true);
		await service.updateRouteStateJob();

		expect(readPaused).toHaveBeenCalledWith('http://tempo-rpc', '0xgateway');
		expect(service.getPausedChains()).toEqual([ChainApexBridgeEnum.Tempo]);
		expect(service.isChainPaused(ChainApexBridgeEnum.Tempo)).toBe(true);

		readPaused.mockResolvedValueOnce(false);
		await service.updateRouteStateJob();

		expect(service.getPausedChains()).toEqual([]);
		expect(job.stop).toHaveBeenCalledTimes(2);
		expect(job.start).toHaveBeenCalledTimes(2);
	});

	it('keeps the last value when the read fails', async () => {
		readPaused.mockResolvedValueOnce(true);
		await service.updateRouteState();

		readPaused.mockRejectedValueOnce(new Error('rpc down'));
		await service.updateRouteState();

		expect(service.getPausedChains()).toEqual([ChainApexBridgeEnum.Tempo]);
	});

	it('treats a chain that was never read as available when the read fails', async () => {
		readPaused.mockRejectedValueOnce(new Error('rpc down'));
		await service.updateRouteState();

		expect(service.getPausedChains()).toEqual([]);
	});
});
