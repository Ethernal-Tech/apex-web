import { describe, expect, it } from "vitest";
import { getAddEthereumChainParams } from "@/lib/wallet/addChainParams";

describe("getAddEthereumChainParams", () => {
  it("returns Tempo mainnet with an 18-decimal USD placeholder", () => {
    expect(getAddEthereumChainParams(4217n)).toEqual({
      chainId: "0x1079",
      chainName: "Tempo",
      nativeCurrency: { name: "USD", symbol: "USD", decimals: 18 },
      rpcUrls: ["https://rpc.tempo.xyz"],
      blockExplorerUrls: ["https://explore.tempo.xyz"],
    });
  });

  it("returns Tempo Moderato", () => {
    const params = getAddEthereumChainParams(42431n);
    expect(params?.chainId).toBe("0xa5bf");
    expect(params?.rpcUrls).toEqual(["https://rpc.moderato.tempo.xyz"]);
    expect(params?.blockExplorerUrls).toEqual([
      "https://explore.testnet.tempo.xyz",
    ]);
  });

  it("returns nothing for chains the wallet should already know", () => {
    expect(getAddEthereumChainParams(1n)).toBeUndefined();
    expect(getAddEthereumChainParams(137n)).toBeUndefined();
  });
});
