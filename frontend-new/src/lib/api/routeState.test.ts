import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChainApexBridgeEnum,
  RouteStateDto,
  SettingsControllerClient,
} from "@/swagger/apexBridgeApiService";

vi.mock("@/lib/wallet/errors", () => ({ captureException: vi.fn() }));

const { fetchPausedChains, findPausedChain } =
  await import("@/lib/api/routeState");

const tempo = { id: "tempo", label: "Tempo" };
const prime = { id: "prime", label: "Prime" };

describe("findPausedChain", () => {
  it.each([
    ["origin", [tempo, prime], tempo],
    ["destination", [prime, tempo], tempo],
  ])("finds a paused %s", (_, route, expected) => {
    expect(findPausedChain(route, [ChainApexBridgeEnum.Tempo])).toBe(expected);
  });

  it("finds nothing when no chain of the route is paused", () => {
    expect(
      findPausedChain([tempo, prime], [ChainApexBridgeEnum.Nexus]),
    ).toBeUndefined();
    expect(findPausedChain([tempo, prime], [])).toBeUndefined();
  });
});

describe("fetchPausedChains", () => {
  // the generated client takes window as its default fetch
  beforeEach(() => {
    vi.stubGlobal("window", {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("returns the paused chains", async () => {
    vi.spyOn(
      SettingsControllerClient.prototype,
      "getRouteState",
    ).mockResolvedValue(
      new RouteStateDto({ pausedChains: [ChainApexBridgeEnum.Tempo] }),
    );
    await expect(fetchPausedChains()).resolves.toEqual([
      ChainApexBridgeEnum.Tempo,
    ]);
  });

  it("throws when the state cannot be read", async () => {
    vi.spyOn(
      SettingsControllerClient.prototype,
      "getRouteState",
    ).mockRejectedValue(new Error("down"));
    await expect(fetchPausedChains()).rejects.toThrow();
  });
});
