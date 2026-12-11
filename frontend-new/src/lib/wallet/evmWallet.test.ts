import { describe, expect, it, vi } from "vitest";
import evmWalletHandler from "@/lib/wallet/evmWallet";

type Request = (args: {
  method: string;
  params?: unknown[];
}) => Promise<unknown>;

// switchOrAddChain is private; the tests drive it through the provider it calls.
const switchOrAddChain = (request: Request, chainId: bigint) => {
  const handler = evmWalletHandler as unknown as {
    provider: { request: Request };
    switchOrAddChain: (chainId: bigint) => Promise<void>;
  };
  handler.provider = { request };
  return handler.switchOrAddChain(chainId);
};

const rejectSwitchWith = (error: unknown) =>
  vi.fn<Request>(async ({ method }) => {
    if (method === "wallet_switchEthereumChain") throw error;
    return null;
  });

describe("switchOrAddChain", () => {
  it("adds Tempo when the wallet does not know it (4902)", async () => {
    const request = rejectSwitchWith({ code: 4902 });

    await switchOrAddChain(request, 42431n);

    expect(request).toHaveBeenLastCalledWith({
      method: "wallet_addEthereumChain",
      params: [expect.objectContaining({ chainId: "0xa5bf" })],
    });
  });

  it("reads the code from a wrapped provider error", async () => {
    const request = rejectSwitchWith({
      data: { originalError: { code: 4902 } },
    });

    await switchOrAddChain(request, 4217n);

    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "wallet_addEthereumChain" }),
    );
  });

  it("rethrows other switch errors without adding the chain", async () => {
    const rejected = { code: 4001 };
    const request = rejectSwitchWith(rejected);

    await expect(switchOrAddChain(request, 42431n)).rejects.toBe(rejected);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not add a chain it has no parameters for", async () => {
    const rejected = { code: 4902 };
    const request = rejectSwitchWith(rejected);

    await expect(switchOrAddChain(request, 1n)).rejects.toBe(rejected);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("only switches when the wallet knows the chain", async () => {
    const request = vi.fn<Request>(async () => null);

    await switchOrAddChain(request, 42431n);

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0xa5bf" }],
    });
  });
});
