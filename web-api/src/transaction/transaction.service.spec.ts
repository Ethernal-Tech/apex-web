import { BadRequestException } from '@nestjs/common';
import { ChainApexBridgeEnum } from 'src/common/enum';
import { ZERO_ADDRESS_DESTINATION_ERROR } from 'src/utils/chainUtils';
import { TransactionService } from './transaction.service';
import { CreateTransactionDto } from './transaction.dto';

describe('TransactionService paused route guard', () => {
	const dto = {
		senderAddress: '0x0000000000000000000000000000000000000001',
		originChain: ChainApexBridgeEnum.Tempo,
		destinationChain: ChainApexBridgeEnum.Nexus,
		destinationAddress: '0x0000000000000000000000000000000000000002',
		amount: '1000000',
		tokenID: 1,
	} as CreateTransactionDto;

	const createService = (paused: string[]) =>
		new TransactionService(
			{} as any,
			{
				SettingsResponse: { enabledChains: ['tempo', 'nexus', 'solana'] },
				isChainPaused: (chain: string) => paused.includes(chain),
			} as any,
			{} as any,
		);

	it.each([
		['origin', ['tempo']],
		['destination', ['nexus']],
	])('createEth rejects when the %s is paused', (_name, paused) => {
		expect(() => createService(paused).createEth(dto)).toThrow(
			BadRequestException,
		);
		expect(() => createService(paused).createEth(dto)).toThrow(/paused/);
	});

	it('lets the request past the guard when its chains are not paused', () => {
		// The zero-address check runs right after the guard, so reaching it
		// proves the guard let the request through.
		const zeroDestination = {
			...dto,
			destinationAddress: '0x0000000000000000000000000000000000000000',
		} as CreateTransactionDto;

		expect(() => createService([]).createEth(zeroDestination)).toThrow(
			ZERO_ADDRESS_DESTINATION_ERROR,
		);
		expect(() => createService(['solana']).createEth(zeroDestination)).toThrow(
			ZERO_ADDRESS_DESTINATION_ERROR,
		);
	});

	it('createSolana rejects a paused destination', async () => {
		await expect(
			createService(['nexus']).createSolana({
				...dto,
				originChain: ChainApexBridgeEnum.Solana,
			} as CreateTransactionDto),
		).rejects.toThrow(/paused/);
	});
});
