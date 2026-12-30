import { fetchAddressBalance } from "@/lib/api/balance";
import type { SettingsResponse } from "@/lib/api/settings";
import { createUtxo, type SimpleUtxo } from "@/lib/cardano/utxoMinValue";
import { isBitcoinChain, isEvmChain, isSolanaChain } from "@/lib/chains";
import { getCurrencyID, getTokenConfig, LovelaceTokenName } from "@/lib/tokens";
import btcWalletHandler from "@/lib/wallet/btcWallet";
import cardanoWalletHandler from "@/lib/wallet/cardanoWallet";
import { UtxoRetrieverEnum } from "@/lib/wallet/enums";
import { captureException } from "@/lib/wallet/errors";
import evmWalletHandler from "@/lib/wallet/evmWallet";
import solWalletHandler from "@/lib/wallet/solWallet";
import { normalizeNativeTokenKey } from "@/lib/wallet/tokenKey";
import { getUtxoRetrieverType } from "@/lib/wallet/utxoRetrieverType";

/** tokenID → raw smallest-unit amount string (wei / lovelace / lamports). */
export type WalletBalances = Record<string, string>;

export type WalletBalanceState = {
  balance: WalletBalances;
  utxos?: SimpleUtxo[];
  /** Bitcoin only: satoshis that can't be bridged until their tx is in a block */
  pendingAmount?: string;
};

const WALLET_UPDATE_BALANCE_INTERVAL = 5000;
// also Solana and Bitcoin: their balance comes from web-api, which asks a node for all users
const DEFAULT_UPDATE_BALANCE_INTERVAL = 30000;

export function getUpdateBalanceInterval(srcChain: string | undefined): number {
  if (!srcChain || isSolanaChain(srcChain) || isBitcoinChain(srcChain)) {
    return DEFAULT_UPDATE_BALANCE_INTERVAL;
  }

  return getUtxoRetrieverType(srcChain) === UtxoRetrieverEnum.Wallet
    ? WALLET_UPDATE_BALANCE_INTERVAL
    : DEFAULT_UPDATE_BALANCE_INTERVAL;
}

function mapApiBalanceToWalletBalances(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
  data: { amount: string; tokens: { unit: string; amount: string }[] },
): WalletBalances {
  const finalBalance: WalletBalances = {};
  for (const tokenID of dirTokens) {
    const tokenConfig = getTokenConfig(settings, srcChain, tokenID);
    const isCurrencyToken = currencyID !== undefined && tokenID === currencyID;
    if (
      !tokenConfig ||
      tokenConfig.chainSpecific === LovelaceTokenName ||
      isCurrencyToken
    ) {
      finalBalance[tokenID.toString()] = data.amount ?? "0";
      continue;
    }

    const asset = tokenConfig.chainSpecific;
    const hit = data.tokens.find(
      (t) => t.unit === asset || t.unit.toLowerCase() === asset.toLowerCase(),
    );
    finalBalance[tokenID.toString()] = hit?.amount ?? "0";
  }
  return finalBalance;
}

/** Solana: web-api only. Public RPC nodes reject browser requests and Phantom has no balance API. */
async function fetchSolanaWalletBalances(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
): Promise<WalletBalances> {
  const address = solWalletHandler.getAddress();
  const splMints = dirTokens
    .map((tokenID) => getTokenConfig(settings, srcChain, tokenID))
    .filter(
      (config): config is NonNullable<typeof config> =>
        !!config && config.chainSpecific !== LovelaceTokenName,
    )
    .map((config) => config.chainSpecific);

  const data = await fetchAddressBalance({
    chain: srcChain,
    address,
    tokens: splMints.length > 0 ? splMints : undefined,
  });

  return mapApiBalanceToWalletBalances(
    settings,
    srcChain,
    dirTokens,
    currencyID,
    data,
  );
}

/** Bitcoin: web-api only, so that it is the balance the deposit is built from. */
async function fetchBitcoinWalletBalances(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
): Promise<WalletBalanceState> {
  const data = await fetchAddressBalance({
    chain: srcChain,
    address: btcWalletHandler.getAddress(),
  });

  return {
    balance: mapApiBalanceToWalletBalances(
      settings,
      srcChain,
      dirTokens,
      currencyID,
      data,
    ),
    pendingAmount: data.pendingAmount,
  };
}

async function fetchEvmBalancesFromWallet(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
): Promise<WalletBalances> {
  const promises = dirTokens.map((tokenID) =>
    tokenID === currencyID
      ? evmWalletHandler.getBalance()
      : evmWalletHandler.getERC20Balance(
          getTokenConfig(settings, srcChain, tokenID)!.chainSpecific,
        ),
  );
  const balances = await Promise.all(promises);
  const balancesMap: WalletBalances = {};
  for (let i = 0; i < dirTokens.length; ++i) {
    balancesMap[dirTokens[i]] = balances[i];
  }
  return balancesMap;
}

async function fetchEvmBalancesFromBackend(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
): Promise<WalletBalances> {
  const address = await evmWalletHandler.getAddress();
  if (!address) {
    throw new Error("No connected wallet address.");
  }

  const erc20Addresses = dirTokens
    .filter((tokenID) => tokenID !== currencyID)
    .map((tokenID) => getTokenConfig(settings, srcChain, tokenID))
    .filter(
      (config): config is NonNullable<typeof config> =>
        !!config && config.chainSpecific !== LovelaceTokenName,
    )
    .map((config) => config.chainSpecific);

  const data = await fetchAddressBalance({
    chain: srcChain,
    address,
    tokens: erc20Addresses.length > 0 ? erc20Addresses : undefined,
  });

  return mapApiBalanceToWalletBalances(
    settings,
    srcChain,
    dirTokens,
    currencyID,
    data,
  );
}

/** EVM: MetaMask first, web-api fallback, then throw. */
async function fetchEvmWalletBalances(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
): Promise<WalletBalances> {
  try {
    return await fetchEvmBalancesFromWallet(
      settings,
      srcChain,
      dirTokens,
      currencyID,
    );
  } catch (walletError) {
    console.log(
      "EVM wallet balance failed, falling back to web-api:",
      walletError,
    );
    captureException(walletError, {
      tags: {
        component: "balance.ts",
        action: "fetchEvmBalancesFromWallet",
      },
    });

    try {
      return await fetchEvmBalancesFromBackend(
        settings,
        srcChain,
        dirTokens,
        currencyID,
      );
    } catch (apiError) {
      console.log(`EVM web-api balance fallback failed: ${apiError}`);
      captureException(apiError, {
        tags: {
          component: "balance.ts",
          action: "fetchEvmBalancesFromBackend",
        },
      });
      throw apiError;
    }
  }
}

function mapCardanoAssetMapToWalletBalances(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
  assets: Record<string, string>,
): WalletBalances {
  return dirTokens.reduce((acc: WalletBalances, tokenID: number) => {
    const unit =
      tokenID === currencyID
        ? LovelaceTokenName
        : normalizeNativeTokenKey(
            getTokenConfig(settings, srcChain, tokenID)!.chainSpecific,
          );
    acc[tokenID.toString()] = assets[unit] || "0";
    return acc;
  }, {});
}

/** Single UTXO holding every asset in the wallet, used to size the change output's min lovelace. */
function aggregatedCardanoUtxo(
  address: string,
  assets: Record<string, string>,
): SimpleUtxo {
  const { [LovelaceTokenName]: lovelace = "0", ...tokens } = assets;
  return createUtxo(address, lovelace, tokens);
}

async function fetchCardanoBalancesFromWallet(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
): Promise<WalletBalanceState> {
  const [balance, address] = await Promise.all([
    cardanoWalletHandler.getBalance(),
    cardanoWalletHandler.getChangeAddress(),
  ]);
  const assets: Record<string, string> = {};
  for (const [unit, amount] of Object.entries(balance)) {
    assets[unit] = amount.toString(10);
  }

  return {
    balance: mapCardanoAssetMapToWalletBalances(
      settings,
      srcChain,
      dirTokens,
      currencyID,
      assets,
    ),
    utxos: [aggregatedCardanoUtxo(address, assets)],
  };
}

async function fetchCardanoBalancesFromBackend(
  settings: SettingsResponse,
  srcChain: string,
  dirTokens: number[],
  currencyID: number | undefined,
): Promise<WalletBalanceState> {
  const address = await cardanoWalletHandler.getChangeAddress();
  const data = await fetchAddressBalance({
    chain: srcChain,
    address,
  });

  const assets: Record<string, string> = {
    [LovelaceTokenName]: data.amount ?? "0",
  };
  for (const token of data.tokens) {
    assets[token.unit] = token.amount;
  }

  return {
    balance: mapCardanoAssetMapToWalletBalances(
      settings,
      srcChain,
      dirTokens,
      currencyID,
      assets,
    ),
    utxos: [aggregatedCardanoUtxo(address, assets)],
  };
}

export async function fetchWalletBalances(
  srcChain: string,
  dstChain: string,
  settings: SettingsResponse,
): Promise<WalletBalanceState> {
  const currencyID = getCurrencyID(settings, srcChain);
  const dirTokens = (
    settings.directionConfig[srcChain]?.destChain?.[dstChain] ?? []
  ).map((x) => x.srcTokenID);

  if (currencyID !== undefined && !dirTokens.includes(currencyID)) {
    dirTokens.push(currencyID);
  }

  if (isEvmChain(srcChain)) {
    return {
      balance: await fetchEvmWalletBalances(
        settings,
        srcChain,
        dirTokens,
        currencyID,
      ),
    };
  }

  if (isSolanaChain(srcChain)) {
    return {
      balance: await fetchSolanaWalletBalances(
        settings,
        srcChain,
        dirTokens,
        currencyID,
      ),
    };
  }

  if (isBitcoinChain(srcChain)) {
    return fetchBitcoinWalletBalances(
      settings,
      srcChain,
      dirTokens,
      currencyID,
    );
  }

  const utxoRetrieverType = getUtxoRetrieverType(srcChain);

  if (utxoRetrieverType === UtxoRetrieverEnum.Wallet) {
    try {
      return await fetchCardanoBalancesFromWallet(
        settings,
        srcChain,
        dirTokens,
        currencyID,
      );
    } catch (walletError) {
      console.log(
        "Cardano wallet balance failed, falling back to web-api:",
        walletError,
      );
      captureException(walletError, {
        tags: {
          component: "balance.ts",
          action: "fetchCardanoBalancesFromWallet",
        },
      });
    }
  }

  return await fetchCardanoBalancesFromBackend(
    settings,
    srcChain,
    dirTokens,
    currencyID,
  );
}

export async function safeFetchWalletBalances(
  srcChain: string,
  dstChain: string,
  settings: SettingsResponse,
): Promise<WalletBalanceState | null> {
  try {
    return await fetchWalletBalances(srcChain, dstChain, settings);
  } catch (e) {
    console.log("Error while fetching wallet balance:", e);
    captureException(e, {
      tags: { component: "balance.ts", action: "safeFetchWalletBalances" },
    });
    return null;
  }
}
