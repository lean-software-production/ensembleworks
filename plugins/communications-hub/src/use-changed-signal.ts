import { useCallback, useEffect, useRef } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";

/** Coalesce status-only notifications so a busy capture cannot flood RPC. */
export function useChangedSignal(refetch: () => void) {
  const latest = useRef(refetch);
  latest.current = refetch;
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const changed = useCallback(() => {
    const remaining = 1_000 - (Date.now() - last.current);
    if (remaining <= 0) {
      last.current = Date.now();
      latest.current();
    } else if (timer.current === null) {
      timer.current = setTimeout(() => {
        timer.current = null;
        last.current = Date.now();
        latest.current();
      }, remaining);
    }
  }, []);
  useRealtime("communications-changed", changed);
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);
}
