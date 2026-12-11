import { toHex } from "web3-utils";

/** EIP-3085 `wallet_addEthereumChain` parameters. */
export type AddEthereumChainParameter = {
  chainId: string;
  chainName: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  rpcUrls: string[];
  blockExplorerUrls: string[];
};

// Tempo has no native coin; gas is paid in a USD stablecoin. MetaMask only
// accepts 18 decimals for nativeCurrency, so the placeholder uses 18.
const TEMPO_NATIVE_CURRENCY = { name: "USD", symbol: "USD", decimals: 18 };

const ADDABLE_CHAINS: Record<
  string,
  Omit<AddEthereumChainParameter, "chainId">
> = {
  "4217": {
    chainName: "Tempo",
    nativeCurrency: TEMPO_NATIVE_CURRENCY,
    rpcUrls: ["https://rpc.tempo.xyz"],
    blockExplorerUrls: ["https://explore.tempo.xyz"],
  },
  "42431": {
    chainName: "Tempo Testnet (Moderato)",
    nativeCurrency: TEMPO_NATIVE_CURRENCY,
    rpcUrls: ["https://rpc.moderato.tempo.xyz"],
    blockExplorerUrls: ["https://explore.testnet.tempo.xyz"],
  },
};

/**
 * Parameters to add the chain to the wallet, or undefined for a chain the app
 * expects the wallet to know already.
 */
export const getAddEthereumChainParams = (
  chainId: bigint,
): AddEthereumChainParameter | undefined => {
  const params = ADDABLE_CHAINS[chainId.toString()];
  return params && { chainId: toHex(chainId), ...params };
};
