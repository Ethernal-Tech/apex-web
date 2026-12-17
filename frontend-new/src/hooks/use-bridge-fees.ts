import { useCallback, useEffect, useRef, useState } from "react";
import type { ISettingsState } from "@/lib/api/settings";
import {
  estimateBridgeFees,
  type BridgeFeeEstimate,
} from "@/lib/bridging/estimateFees";
import { BridgingModeEnum } from "@/lib/bridging/mode";

const DEBOUNCE_MS = 500;

export type UseBridgeFeesArgs = {
  enabled: boolean;
  settings: ISettingsState | undefined;
  srcChain: string;
  dstChain: string;
  senderAddress: string;
  destinationAddress: string;
  amountDisplay: string;
  tokenID: number | undefined;
  currencyID: number | undefined;
  /** Gateway currency token of the source chain, set for chains without a native coin. */
  currencyToken: string | undefined;
  currencyBalanceDfm: string;
};

export type UseBridgeFeesResult = BridgeFeeEstimate & {
  /** True from the moment inputs change until the matching estimate lands. */
  loading: boolean;
  /** Re-runs the estimation with the current inputs. */
  refresh: () => void;
};

const EMPTY: BridgeFeeEstimate = {
  userWalletFeeDfm: undefined,
  walletFeeInCurrency: true,
  walletFeeError: undefined,
  bridgeTxFeeDfm: "0",
  operationFeeDfm: "0",
  bridgingMode: BridgingModeEnum.Unknown,
};

/** Debounced live fee estimation (500ms). */
export function useBridgeFees(args: UseBridgeFeesArgs): UseBridgeFeesResult {
  const {
    enabled,
    settings,
    srcChain,
    dstChain,
    senderAddress,
    destinationAddress,
    amountDisplay,
    tokenID,
    currencyID,
    currencyToken,
    currencyBalanceDfm,
  } = args;

  const [estimate, setEstimate] = useState<BridgeFeeEstimate>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const reqIdRef = useRef(0);

  const refresh = useCallback(() => setRefreshNonce((n) => n + 1), []);

  useEffect(() => {
    // Invalidate any in-flight estimate for the previous inputs.
    const reqId = ++reqIdRef.current;

    if (!enabled || !settings || tokenID === undefined) {
      setEstimate(EMPTY);
      setLoading(false);
      return;
    }

    // Mark loading right away so submit stays blocked during the debounce.
    setLoading(true);

    const handle = window.setTimeout(() => {
      void estimateBridgeFees({
        settings,
        srcChain,
        dstChain,
        senderAddress,
        destinationAddress,
        amountDisplay,
        tokenID,
        currencyID,
        currencyToken,
        currencyBalanceDfm,
      }).then((result) => {
        if (reqId !== reqIdRef.current) return;
        setEstimate(result);
        setLoading(false);
      });
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(handle);
    };
  }, [
    enabled,
    settings,
    srcChain,
    dstChain,
    senderAddress,
    destinationAddress,
    amountDisplay,
    tokenID,
    currencyID,
    currencyToken,
    currencyBalanceDfm,
    refreshNonce,
  ]);

  return { ...estimate, loading, refresh };
}
