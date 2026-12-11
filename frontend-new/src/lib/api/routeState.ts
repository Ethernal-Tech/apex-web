import { queryOptions } from "@tanstack/react-query";
import { ErrorResponse, tryCatchJsonByAction } from "@/lib/fetchUtils";
import { captureException } from "@/lib/wallet/errors";
import {
  ChainApexBridgeEnum,
  SettingsControllerClient,
} from "@/swagger/apexBridgeApiService";

/** web-api refreshes the paused state every 30 s. */
export const REFETCH_ROUTE_STATE_MS = 30_000;

/** Chains whose gateway is paused: no bridging to or from them is accepted. */
export async function fetchPausedChains(): Promise<ChainApexBridgeEnum[]> {
  const resp = await tryCatchJsonByAction(
    () => new SettingsControllerClient().getRouteState(),
    false,
  );
  if (resp instanceof ErrorResponse) {
    captureException(resp, {
      tags: { component: "routeState.ts", action: "fetchPausedChains" },
    });
    throw new Error(resp.err);
  }

  return resp.pausedChains;
}

/** The first chain of the route whose gateway is paused, if any. */
export function findPausedChain<T extends { id: string }>(
  route: readonly T[],
  pausedChains: readonly ChainApexBridgeEnum[],
): T | undefined {
  return route.find((chain) =>
    pausedChains.some((paused) => paused === chain.id),
  );
}

export function routeStateQueryOptions() {
  return queryOptions({
    queryKey: ["routeState"] as const,
    queryFn: fetchPausedChains,
    refetchInterval: REFETCH_ROUTE_STATE_MS,
    retry: false,
  });
}
