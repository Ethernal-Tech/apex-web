import { useQuery } from "@tanstack/react-query";
import { routeStateQueryOptions } from "@/lib/api/routeState";
import { useHydrated } from "@/hooks/use-hydrated";
import type { ChainApexBridgeEnum } from "@/swagger/apexBridgeApiService";

/**
 * Chains whose gateway is paused. Empty until the page hydrates and while the
 * state cannot be read: web-api rejects a paused route on submit either way.
 */
export function usePausedChains(): ChainApexBridgeEnum[] {
  const hydrated = useHydrated();
  const { data } = useQuery(routeStateQueryOptions());
  return hydrated ? (data ?? []) : [];
}
