import { useEffect, useRef, useState } from 'react';
import { onSessionExpired } from '../../api/client';

export const DEFAULT_LIVE_REFRESH_INTERVAL_MS = 30_000;

export interface UseLiveRefreshOptions {
  /** Callback invoked on window focus, visibility restore, and periodic interval. */
  onRefresh: () => void | Promise<void>;
  /** Pause polling and focus/visibility refreshes (e.g. while an edit modal is open). */
  isPaused?: boolean;
  /** Polling interval in milliseconds while the tab is visible. Defaults to 30,000 ms. */
  intervalMs?: number;
}

/**
 * Keeps the active page synchronized across concurrent users by refetching on:
 * - `window` `focus`
 * - `document` `visibilitychange` (when transitioning to `visible`)
 * - A 30-second interval while the document is visible
 *
 * Automatically pauses whenever `isPaused` is `true` or a session-expiry event is detected.
 */
export function useLiveRefresh({
  onRefresh,
  isPaused = false,
  intervalMs = DEFAULT_LIVE_REFRESH_INTERVAL_MS,
}: UseLiveRefreshOptions): void {
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const inFlightRef = useRef(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    return onSessionExpired(() => {
      setSessionExpired(true);
    });
  }, []);

  const effectivePaused = isPaused || sessionExpired;

  useEffect(() => {
    if (effectivePaused) {
      return;
    }

    const triggerRefresh = (): void => {
      if (inFlightRef.current) {
        return;
      }
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }

      inFlightRef.current = true;
      Promise.resolve(onRefreshRef.current())
        .catch(() => {
          // Individual page loaders handle their own error state; prevent unhandled rejections.
        })
        .finally(() => {
          inFlightRef.current = false;
        });
    };

    const handleFocus = (): void => {
      triggerRefresh();
    };

    const handleVisibilityChange = (): void => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible'
      ) {
        triggerRefresh();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleFocus);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    const timerId =
      intervalMs > 0
        ? globalThis.setInterval(() => {
            if (
              typeof document === 'undefined' ||
              document.visibilityState === 'visible'
            ) {
              triggerRefresh();
            }
          }, intervalMs)
        : undefined;

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleFocus);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (timerId !== undefined) {
        globalThis.clearInterval(timerId);
      }
    };
  }, [effectivePaused, intervalMs]);
}
