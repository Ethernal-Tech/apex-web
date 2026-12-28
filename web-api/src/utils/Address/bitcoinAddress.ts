import { bech32, bech32m } from 'bech32';
import { createHash } from 'crypto';
import { decodeBase58 } from '../solanaAddress';

export type BitcoinAddress = {
	/** Lowest amount nodes relay to this type of address, in satoshis */
	dustLimit: bigint;
};

const PUBLIC_KEY_HASH_VERSION = { mainnet: 0x00, testnet: 0x6f };
const SCRIPT_HASH_VERSION = { mainnet: 0x05, testnet: 0xc4 };
// test networks share the prefix, except regtest, which local setups use
const SEGWIT_PREFIXES = { mainnet: ['bc'], testnet: ['tb', 'bcrt'] };

const P2PKH_DUST = BigInt(546);
const P2SH_DUST = BigInt(540);
const P2WPKH_DUST = BigInt(294);
const P2WSH_AND_P2TR_DUST = BigInt(330);

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest();

const parseBase58 = (
	address: string,
	network: 'mainnet' | 'testnet',
): BitcoinAddress | undefined => {
	const decoded = decodeBase58(address);
	// version, 20 bytes of hash and 4 bytes of checksum
	if (decoded.length !== 25) {
		return;
	}

	const checksum = sha256(sha256(decoded.subarray(0, 21))).subarray(0, 4);
	if (!checksum.equals(decoded.subarray(21))) {
		return;
	}

	switch (decoded[0]) {
		case PUBLIC_KEY_HASH_VERSION[network]:
			return { dustLimit: P2PKH_DUST };
		case SCRIPT_HASH_VERSION[network]:
			return { dustLimit: P2SH_DUST };
	}
};

const parseSegwit = (
	address: string,
	network: 'mainnet' | 'testnet',
): BitcoinAddress | undefined => {
	// version 0 uses bech32, later versions bech32m
	const v0 = bech32.decodeUnsafe(address);
	const decoded = v0 ?? bech32m.decodeUnsafe(address);
	if (!decoded || !SEGWIT_PREFIXES[network].includes(decoded.prefix)) {
		return;
	}

	const [version, ...words] = decoded.words;
	const program = bech32.fromWordsUnsafe(words);

	if (v0 && version === 0 && program?.length === 20) {
		return { dustLimit: P2WPKH_DUST };
	}
	if (v0 && version === 0 && program?.length === 32) {
		return { dustLimit: P2WSH_AND_P2TR_DUST };
	}
	if (!v0 && version === 1 && program?.length === 32) {
		return { dustLimit: P2WSH_AND_P2TR_DUST };
	}
};

/**
 * Returns undefined if it is not an address of the network, or if it is of a type the bridge does not
 * pay to: P2PKH, P2SH, P2WPKH, P2WSH and P2TR are supported.
 */
export const parseBitcoinAddress = (
	address: string,
	isMainnet: boolean,
): BitcoinAddress | undefined => {
	const network = isMainnet ? 'mainnet' : 'testnet';

	try {
		return parseSegwit(address, network) ?? parseBase58(address, network);
	} catch {
		return;
	}
};
