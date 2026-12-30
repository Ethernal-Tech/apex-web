import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { chainInfosQueryOptions } from "@/lib/api/chainInfo";
import {
  lockedTokensQueryOptions,
  type LockedTokensResponse,
} from "@/lib/api/lockedTokens";
import { setTokenInfosRegistry } from "@/lib/tokenInfo";
import {
  useLockedBreakdown,
  type LockedBreakdown,
} from "./use-locked-breakdown";

const BTC = 40;

/** What the hook makes of a `GET /lockedTokens` response. */
function breakdownOf(response: LockedTokensResponse): LockedBreakdown {
  setTokenInfosRegistry({
    network: "testnet",
    tokens: [{ tokenID: BTC, label: "BTC", icon: "" }],
    unknownToken: { tokenID: 0, label: "", icon: "" },
  });

  const client = new QueryClient();
  client.setQueryData(lockedTokensQueryOptions.queryKey, response);
  client.setQueryData(chainInfosQueryOptions.queryKey, {
    network: "testnet",
    chains: [
      {
        chain: "bitcoin",
        label: "Bitcoin",
        icon: "bitcoin.svg",
        color: "#F7931A",
        order: 15,
        category: "utxo",
        symbol: "BTC",
      },
    ],
    unknownChain: { chain: "", color: "#3B92FF" },
  });

  let breakdown: LockedBreakdown | undefined;
  const Probe = () => {
    breakdown = useLockedBreakdown();
    return null;
  };
  renderToString(
    createElement(QueryClientProvider, { client }, createElement(Probe)),
  );
  return breakdown!;
}

describe("useLockedBreakdown", () => {
  it("lists the locked bitcoins and the addresses holding them", () => {
    const { utxo } = breakdownOf({
      chains: { bitcoin: { [BTC]: { tb1a: "2172", tb1b: "0" } } },
      totalTransferred: { bitcoin: { [BTC]: "500" } },
    }).worlds;

    const row = (amount: number) => ({ tokenID: BTC, name: "BTC", amount });
    const chain = { chain: "bitcoin", label: "Bitcoin" };
    expect(utxo.locked).toEqual([{ ...chain, rows: [row(0.002172)] }]);
    expect(utxo.summaryLocked).toEqual([row(0.002172)]);
    expect(utxo.bridged).toEqual([{ ...chain, rows: [row(0.0005)] }]);
    expect(utxo.holders).toEqual([
      {
        ...chain,
        addresses: [
          { address: "tb1a", rows: [row(0.002172)] },
          { address: "tb1b", rows: [row(0)] },
        ],
      },
    ]);
  });

  it("keeps Bitcoin at zero, and drops an empty Cardano or EVM chain", () => {
    const { utxo, evm } = breakdownOf({
      chains: {
        bitcoin: { [BTC]: { tb1a: "0" } },
        vector: { 1: { addr1a: "0" } },
        polygon: { 1: { "0xa": "0" } },
      },
      totalTransferred: { bitcoin: { [BTC]: "0" } },
    }).worlds;

    expect(utxo.locked.map((c) => c.chain)).toEqual(["bitcoin"]);
    expect(utxo.holders.map((c) => c.chain)).toEqual(["bitcoin"]);
    expect(utxo.bridged).toEqual([]);
    expect(evm.locked).toEqual([]);
    expect(evm.holders).toEqual([]);
  });
});
