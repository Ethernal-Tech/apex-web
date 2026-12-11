import { BadRequestException, Logger } from '@nestjs/common';
import Web3 from 'web3';
import { BalanceTokenDto } from './balance.dto';

const ERC20_BALANCE_ABI = [
	{
		constant: true,
		inputs: [{ name: '_owner', type: 'address' }],
		name: 'balanceOf',
		outputs: [{ name: 'balance', type: 'uint256' }],
		type: 'function',
	},
] as const;

export async function fetchEvmAddressBalance(
	rpcUrl: string,
	address: string,
	tokenAddresses: string[],
	_timeoutMs: number,
	currencyToken?: string,
): Promise<{ amount: string; tokens: BalanceTokenDto[] }> {
	const web3 = new Web3(rpcUrl);

	try {
		Logger.debug(`evm getBalance: ${address} via ${rpcUrl}`);
		const readBalanceOf = async (tokenAddress: string): Promise<string> => {
			const contract = new web3.eth.Contract(
				ERC20_BALANCE_ABI as any,
				tokenAddress,
			);
			const raw = await contract.methods.balanceOf(address).call();
			const value = Array.isArray(raw) ? raw[0] : raw;
			return BigInt(value as any).toString(10);
		};

		// a chain with a currency token has no native coin to report
		const amount = currencyToken
			? await readBalanceOf(currencyToken)
			: (await web3.eth.getBalance(address)).toString();

		const tokens: BalanceTokenDto[] = [];
		for (const tokenAddress of tokenAddresses) {
			try {
				tokens.push({
					unit: tokenAddress,
					amount: await readBalanceOf(tokenAddress),
				});
			} catch (e) {
				Logger.warn(
					`Failed ERC-20 balanceOf for ${tokenAddress}: ${String(e)}`,
				);
				tokens.push({ unit: tokenAddress, amount: '0' });
			}
		}

		return { amount, tokens };
	} catch (e) {
		throw new BadRequestException(
			`Failed to fetch EVM balance: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
}
