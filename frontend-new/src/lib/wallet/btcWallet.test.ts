import { afterEach, describe, expect, it, vi } from "vitest";
import btcWalletHandler from "@/lib/wallet/btcWallet";
import appSettings from "@/settings/appSettings";

const ADDRESS = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";
const OTHER = "tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7";
const MAINNET = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const KEY = `02${"ab".repeat(32)}`;
const PSBT = btoa("psbt\xff\x01");
const PSBT_HEX = "70736274ff01";

type Listener = () => void;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** UniSat as its documentation describes it. */
function unisat({ chain = "BITCOIN_TESTNET4", address = ADDRESS } = {}) {
  const listeners: Record<string, Listener[]> = {};
  const state = { chain, accounts: [address] };
  return {
    state,
    emit: async (event: string) => {
      listeners[event]?.forEach((listener) => listener());
      await settle();
    },
    provider: {
      requestAccounts: vi.fn(async () => state.accounts),
      getAccounts: vi.fn(async () => state.accounts),
      getPublicKey: vi.fn(async () => KEY),
      getChain: vi.fn(async () => ({ enum: state.chain })),
      switchChain: vi.fn(async (next: string) => {
        state.chain = next;
      }),
      signPsbt: vi.fn(async () => "signed"),
      on: (event: string, listener: Listener) => {
        (listeners[event] ??= []).push(listener);
      },
      removeListener: (event: string, listener: Listener) => {
        listeners[event] = listeners[event].filter((x) => x !== listener);
      },
    },
  };
}

function xverse({ network = "Testnet4", connected = false } = {}) {
  const state = { network, connected };
  const account = () => ({
    addresses: [
      { purpose: "ordinals", address: OTHER, publicKey: "00" },
      { purpose: "payment", address: ADDRESS, publicKey: KEY },
    ],
    network: { bitcoin: { name: state.network } },
  });
  const request = vi.fn(
    async (method: string, params: { name: string } | null) => {
      switch (method) {
        case "wallet_connect":
          state.connected = true;
          return { result: account() };
        case "wallet_getAccount":
          return state.connected
            ? { result: account() }
            : { error: { code: -32002, message: "Access denied" } };
        case "wallet_changeNetwork":
          state.network = params!.name;
          return { result: null };
        case "signPsbt":
          return { result: { psbt: "signed" } };
        default:
          return { result: null };
      }
    },
  );
  return {
    state,
    request,
    provider: { request, addListener: vi.fn(() => () => undefined) },
  };
}

const onAccountChanged = vi.fn(async () => undefined);
const onDisconnected = vi.fn(async () => undefined);
const enable = (name: string) =>
  btcWalletHandler.enable(name, onAccountChanged, onDisconnected);

afterEach(async () => {
  await btcWalletHandler.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("installed wallets", () => {
  it("lists the supported ones that are there", () => {
    vi.stubGlobal("window", {
      unisat: unisat().provider,
      XverseProviders: { BitcoinProvider: xverse().provider },
      // OKX without a provider for the test network
      okxwallet: { bitcoin: {} },
    });
    expect(btcWalletHandler.getInstalledWallets().map((w) => w.name)).toEqual([
      "Xverse",
      "UniSat",
    ]);
  });
});

describe("UniSat", () => {
  it("switches the network, and signs every input without finalizing", async () => {
    const wallet = unisat({ chain: "BITCOIN_MAINNET" });
    vi.stubGlobal("window", { unisat: wallet.provider });

    await enable("UniSat");
    expect(wallet.provider.switchChain).toHaveBeenCalledWith(
      "BITCOIN_TESTNET4",
    );
    expect(btcWalletHandler.getAddress()).toBe(ADDRESS);
    expect(btcWalletHandler.getPublicKey()).toBe(KEY);

    await expect(btcWalletHandler.signPsbt(PSBT, 2)).resolves.toBe("signed");
    expect(wallet.provider.signPsbt).toHaveBeenCalledWith(PSBT_HEX, {
      autoFinalized: false,
      toSignInputs: [
        { index: 0, address: ADDRESS },
        { index: 1, address: ADDRESS },
      ],
    });
  });

  it("asks nothing when the site is connected already", async () => {
    const wallet = unisat();
    vi.stubGlobal("window", { unisat: wallet.provider });
    await enable("UniSat");
    expect(wallet.provider.requestAccounts).not.toHaveBeenCalled();
  });

  it("follows an account change", async () => {
    const wallet = unisat();
    vi.stubGlobal("window", { unisat: wallet.provider });
    await enable("UniSat");

    await wallet.emit("accountsChanged");
    expect(onAccountChanged).not.toHaveBeenCalled();

    wallet.state.accounts = [OTHER];
    await wallet.emit("accountsChanged");
    expect(onAccountChanged).toHaveBeenCalledTimes(1);
    expect(btcWalletHandler.getAddress()).toBe(OTHER);
  });

  it("disconnects when it is locked or on another network", async () => {
    const wallet = unisat();
    vi.stubGlobal("window", { unisat: wallet.provider });
    await enable("UniSat");

    wallet.state.accounts = [];
    await wallet.emit("accountsChanged");
    expect(onDisconnected).toHaveBeenCalledTimes(1);

    wallet.state.accounts = [ADDRESS];
    wallet.state.chain = "BITCOIN_MAINNET";
    await wallet.emit("networkChanged");
    expect(onDisconnected).toHaveBeenCalledTimes(2);
  });

  it("notices a changed account that was not reported", async () => {
    const wallet = unisat();
    vi.stubGlobal("window", { unisat: wallet.provider });
    await enable("UniSat");
    await btcWalletHandler.checkActiveAddress(ADDRESS);

    wallet.state.accounts = [OTHER];
    await expect(btcWalletHandler.checkActiveAddress(ADDRESS)).rejects.toThrow(
      /account changed/,
    );
  });

  it("stops listening after a disconnect", async () => {
    const wallet = unisat();
    vi.stubGlobal("window", { unisat: wallet.provider });
    await enable("UniSat");
    await btcWalletHandler.disconnect();

    wallet.state.accounts = [OTHER];
    await wallet.emit("accountsChanged");
    expect(onAccountChanged).not.toHaveBeenCalled();
    expect(btcWalletHandler.checkWallet()).toBe(false);
  });
});

describe("Xverse", () => {
  it("connects the payment address, switches the network and never broadcasts", async () => {
    const wallet = xverse({ network: "Mainnet" });
    vi.stubGlobal("window", {
      XverseProviders: { BitcoinProvider: wallet.provider },
    });

    await enable("Xverse");
    expect(wallet.state.network).toBe("Testnet4");
    expect(btcWalletHandler.getAddress()).toBe(ADDRESS);

    await expect(btcWalletHandler.signPsbt(PSBT, 2)).resolves.toBe("signed");
    expect(wallet.request).toHaveBeenCalledWith("signPsbt", {
      psbt: PSBT,
      signInputs: { [ADDRESS]: [0, 1] },
      broadcast: false,
    });
  });

  it("passes on what the wallet refused", async () => {
    const wallet = xverse({ connected: true });
    vi.stubGlobal("window", {
      XverseProviders: { BitcoinProvider: wallet.provider },
    });
    await enable("Xverse");

    wallet.request.mockResolvedValueOnce({
      error: { code: -32000, message: "User rejected the request" },
    });
    await expect(btcWalletHandler.signPsbt(PSBT, 1)).rejects.toThrow(
      "User rejected the request",
    );
  });
});

describe("OKX", () => {
  const okx = (address: string) => {
    const provider = {
      connect: vi.fn(async () => ({ address, publicKey: KEY })),
      signPsbt: vi.fn(async () => "signed"),
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    vi.stubGlobal("window", { okxwallet: { bitcoinSignet: provider } });
    return provider;
  };

  it("is not offered on testnet4, for which it documents no provider", async () => {
    const { connect } = okx(ADDRESS);
    await expect(enable("OKX Wallet")).rejects.toThrow(/not found/);
    expect(connect).not.toHaveBeenCalled();
  });

  it("asks once, and signs without finalizing", async () => {
    vi.spyOn(appSettings, "bitcoinTestnet", "get").mockReturnValue("signet");
    const wallet = okx(ADDRESS);
    await enable("OKX Wallet");
    expect(wallet.connect).toHaveBeenCalledTimes(1);

    await expect(btcWalletHandler.signPsbt(PSBT, 1)).resolves.toBe("signed");
    expect(wallet.signPsbt).toHaveBeenCalledWith(
      PSBT_HEX,
      expect.objectContaining({ autoFinalized: false }),
    );
  });

  it("refuses an address of another network", async () => {
    vi.spyOn(appSettings, "bitcoinTestnet", "get").mockReturnValue("signet");
    okx(MAINNET);
    await expect(enable("OKX Wallet")).rejects.toThrow(/network/i);
    expect(btcWalletHandler.checkWallet()).toBe(false);
  });
});
