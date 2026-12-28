/* eslint-disable @typescript-eslint/no-explicit-any */
import appSettings from "@/settings/appSettings";
import { parseBitcoinAddress } from "@/lib/wallet/bitcoinAddress";
import { captureAndThrowError } from "@/lib/wallet/errors";
import { base64ToUint8Array } from "@/lib/wallet/solanaTx";

type WalletInfo = {
  name: string;
  icon: string;
  version: string;
};

export type BtcAccount = {
  /** Address the deposits are paid from. */
  address: string;
  /** Its public key in hex, x-only for taproot in some wallets. */
  publicKey: string;
};

/**
 * What the bridge needs from a wallet. The API of cardano-api builds and
 * broadcasts the deposit, so a wallet only signs, and must never broadcast.
 */
type BtcWalletAdapter = {
  isInstalled: () => boolean;
  /** Asks the user for access and, where the wallet can do it, for the right network. */
  connect: () => Promise<BtcAccount>;
  /** The account in use now. Throws if it is not connected or on another network. */
  getAccount: () => Promise<BtcAccount>;
  /** Returns the signed PSBT, in base64 or hex. */
  signPsbt: (
    psbtBase64: string,
    address: string,
    inputCount: number,
  ) => Promise<string>;
  /** Calls back when the account or the network may have changed. */
  subscribe: (onChange: () => void) => () => void;
  disconnect?: () => Promise<unknown>;
};

type BitcoinNetwork = "mainnet" | "testnet4" | "signet";

const bitcoinNetwork = (): BitcoinNetwork =>
  appSettings.isMainnet ? "mainnet" : appSettings.bitcoinTestnet;

const wrongNetworkError = () =>
  new Error(
    `Oops! You're connected to the wrong network. Please switch your wallet to Bitcoin ${bitcoinNetwork()} and try again.`,
  );

const allInputs = (inputCount: number) =>
  Array.from({ length: inputCount }, (_, i) => i);

const base64ToHex = (base64: string): string =>
  Array.from(base64ToUint8Array(base64), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** Listens to every one of the events, returns how to stop. */
const subscribeTo = (provider: any, events: string[], onChange: () => void) => {
  events.forEach((event) => provider.on?.(event, onChange));
  return () =>
    events.forEach((event) => provider.removeListener?.(event, onChange));
};

/**
 * Xverse answers with JSON-RPC responses. It has a separate address for payments,
 * so inscriptions and runes are not on the address the deposit is paid from.
 * @see https://docs.xverse.app/sats-connect
 */
const xverseNetworks: Record<BitcoinNetwork, string> = {
  mainnet: "Mainnet",
  testnet4: "Testnet4",
  signet: "Signet",
};

const xverseProvider = () =>
  (window as any).XverseProviders?.BitcoinProvider as any;

const xverseRequest = async (method: string, params: unknown) => {
  const response = await xverseProvider().request(method, params);
  if (response?.error) {
    throw new Error(response.error.message || `Xverse refused ${method}`);
  }
  return response?.result;
};

const xverseIsOnNetwork = (result: any): boolean =>
  result?.network?.bitcoin?.name === xverseNetworks[bitcoinNetwork()];

const xverseAccount = (result: any): BtcAccount => {
  if (!xverseIsOnNetwork(result)) throw wrongNetworkError();

  const payment = result.addresses?.find((x: any) => x.purpose === "payment");
  if (!payment) throw new Error("Xverse returned no payment address.");
  return { address: payment.address, publicKey: payment.publicKey };
};

const xverse: BtcWalletAdapter = {
  isInstalled: () => !!xverseProvider(),
  connect: async () => {
    const result = await xverseRequest("wallet_connect", {
      addresses: ["payment"],
      message: "Connect to Skyline Bridge",
    });
    if (xverseIsOnNetwork(result)) return xverseAccount(result);

    await xverseRequest("wallet_changeNetwork", {
      name: xverseNetworks[bitcoinNetwork()],
    });
    return xverse.getAccount();
  },
  getAccount: async () =>
    xverseAccount(await xverseRequest("wallet_getAccount", null)),
  signPsbt: async (psbt, address, inputCount) => {
    const result = await xverseRequest("signPsbt", {
      psbt,
      signInputs: { [address]: allInputs(inputCount) },
      broadcast: false,
    });
    return result?.psbt;
  },
  subscribe: (onChange) => {
    const stops = ["accountChange", "networkChange", "disconnect"].map(
      (eventName) =>
        xverseProvider().addListener?.({ eventName, cb: onChange }),
    );
    return () => stops.forEach((stop) => stop?.());
  },
  disconnect: () => xverseRequest("wallet_disconnect", null),
};

/** Options of signPsbt, the same for UniSat and OKX. Both finalize by default. */
const signOptions = (address: string, inputCount: number) => ({
  autoFinalized: false,
  toSignInputs: allInputs(inputCount).map((index) => ({ index, address })),
});

/** @see https://docs.unisat.io/developer-support/open-api-documentation/unisat-wallet */
const unisatChains: Record<BitcoinNetwork, string> = {
  mainnet: "BITCOIN_MAINNET",
  testnet4: "BITCOIN_TESTNET4",
  signet: "BITCOIN_SIGNET",
};

const unisatProvider = () => (window as any).unisat as any;

const unisatIsOnNetwork = async (): Promise<boolean> =>
  (await unisatProvider().getChain())?.enum === unisatChains[bitcoinNetwork()];

const unisat: BtcWalletAdapter = {
  isInstalled: () => !!unisatProvider(),
  connect: async () => {
    await unisatProvider().requestAccounts();
    if (!(await unisatIsOnNetwork())) {
      await unisatProvider().switchChain(unisatChains[bitcoinNetwork()]);
    }
    return unisat.getAccount();
  },
  getAccount: async () => {
    if (!(await unisatIsOnNetwork())) throw wrongNetworkError();

    const [address] = await unisatProvider().getAccounts();
    if (!address) throw new Error("No accounts connected");
    return { address, publicKey: await unisatProvider().getPublicKey() };
  },
  signPsbt: (psbt, address, inputCount) =>
    unisatProvider().signPsbt(
      base64ToHex(psbt),
      signOptions(address, inputCount),
    ),
  subscribe: (onChange) =>
    subscribeTo(
      unisatProvider(),
      ["accountsChanged", "networkChanged"],
      onChange,
    ),
};

/**
 * OKX has a provider per network, and none for testnet4 in its documentation.
 * @see https://web3.okx.com/onchainos/dev-docs/wallet/dapp-connect/chains/bitcoin/provider
 */
const okxProvider = () => {
  const okxwallet = (window as any).okxwallet;
  switch (bitcoinNetwork()) {
    case "mainnet":
      return okxwallet?.bitcoin;
    case "signet":
      return okxwallet?.bitcoinSignet;
  }
};

const okxConnect = async (): Promise<BtcAccount> => {
  const account = await okxProvider().connect();
  if (!account?.address) throw new Error("No accounts connected");
  return { address: account.address, publicKey: account.publicKey };
};

const okx: BtcWalletAdapter = {
  isInstalled: () => !!okxProvider(),
  connect: okxConnect,
  // the only call both providers have; asks nothing once the site is connected
  getAccount: okxConnect,
  signPsbt: (psbt, address, inputCount) =>
    okxProvider().signPsbt(base64ToHex(psbt), signOptions(address, inputCount)),
  subscribe: (onChange) =>
    subscribeTo(okxProvider(), ["accountsChanged"], onChange),
  disconnect: async () => okxProvider()?.disconnect?.(),
};

/** In the order they are preferred when more than one is installed. */
const ADAPTERS: Record<string, BtcWalletAdapter> = {
  Xverse: xverse,
  UniSat: unisat,
  "OKX Wallet": okx,
};

export const BTC_SUPPORTED_WALLETS = Object.keys(ADAPTERS);

class BtcWalletHandler {
  private _adapter: BtcWalletAdapter | undefined;
  private _account: BtcAccount | undefined;
  private unsubscribe: () => void = () => undefined;

  getInstalledWallets = (): WalletInfo[] => {
    if (typeof window === "undefined") return [];
    return BTC_SUPPORTED_WALLETS.filter((name) =>
      ADAPTERS[name].isInstalled(),
    ).map((name) => ({ name, icon: "", version: "N/A" }));
  };

  checkWallet = (): boolean => !!this._adapter && !!this._account;

  enable = async (
    walletName: string,
    onAccountChanged: () => Promise<void>,
    /** `reason` is set if the wallet can not be used any more. */
    onDisconnected: (reason?: unknown) => Promise<void>,
  ): Promise<void> => {
    const adapter = ADAPTERS[walletName];
    if (!adapter?.isInstalled()) {
      captureAndThrowError(
        `${walletName} not found. Make sure the extension is installed and unlocked.`,
        "btcWallet.ts",
        "enable",
      );
    }

    this.clear();
    // getAccount asks nothing if the site is connected, e.g. after a page reload
    const account = this.checkAccount(
      adapter.getAccount === adapter.connect
        ? await adapter.connect()
        : await adapter.getAccount().catch(() => adapter.connect()),
    );

    this._adapter = adapter;
    this._account = account;
    this.unsubscribe = adapter.subscribe(() => {
      void this.refresh(onAccountChanged, onDisconnected);
    });
  };

  disconnect = async (): Promise<void> => {
    const adapter = this._adapter;
    // unsubscribed first, so our own disconnect does not trigger the handlers
    this.clear();
    await adapter?.disconnect?.()?.catch((e) => console.log(e));
  };

  getAddress = (): string => this.connectedAccount().address;

  getPublicKey = (): string => this.connectedAccount().publicKey;

  /**
   * Throws if the wallet is not on this address any more. The wallet is asked,
   * since not every one of them reports each change.
   */
  checkActiveAddress = async (address: string): Promise<void> => {
    const { adapter } = this.connected();
    const active = await adapter.getAccount();
    if (active.address !== address || this.getAddress() !== address) {
      captureAndThrowError(
        "Wallet account changed. It looks like you switched accounts in your wallet.",
        "btcWallet.ts",
        "checkActiveAddress",
      );
    }
  };

  /** Signs every input with the connected address. Nothing is broadcast. */
  signPsbt = async (
    psbtBase64: string,
    inputCount: number,
  ): Promise<string> => {
    const { adapter, account } = this.connected();
    const signed = await adapter.signPsbt(
      psbtBase64,
      account.address,
      inputCount,
    );
    if (!signed) {
      captureAndThrowError(
        "The wallet did not return a signed transaction.",
        "btcWallet.ts",
        "signPsbt",
      );
    }
    return signed;
  };

  private refresh = async (
    onAccountChanged: () => Promise<void>,
    onDisconnected: (reason?: unknown) => Promise<void>,
  ) => {
    const adapter = this._adapter;
    if (!adapter) return;

    let account: BtcAccount;
    try {
      account = this.checkAccount(await adapter.getAccount());
    } catch (e) {
      if (this._adapter === adapter) await onDisconnected(e);
      return;
    }

    // disconnected, or connected to another wallet, in the meantime
    if (this._adapter !== adapter) return;
    if (account.address === this._account?.address) return;

    this._account = account;
    await onAccountChanged();
  };

  private checkAccount = (account: BtcAccount): BtcAccount => {
    if (!parseBitcoinAddress(account.address, appSettings.isMainnet)) {
      throw wrongNetworkError();
    }
    return account;
  };

  private connected() {
    if (!this._adapter || !this._account) {
      captureAndThrowError("Wallet not enabled.", "btcWallet.ts", "connected");
    }
    return { adapter: this._adapter, account: this._account };
  }

  private connectedAccount = (): BtcAccount => this.connected().account;

  private clear() {
    this.unsubscribe();
    this.unsubscribe = () => undefined;
    this._adapter = undefined;
    this._account = undefined;
  }
}

const btcWalletHandler = new BtcWalletHandler();
export default btcWalletHandler;
