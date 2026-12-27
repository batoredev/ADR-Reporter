"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, apiGet } from "./client";

const REFRESH_EVENT = "adr:refresh";

/** Reloads the data shown on the page, for example after an action changed it. */
export function refreshData() {
  window.dispatchEvent(new Event(REFRESH_EVENT));
}

/** No answer at all, or none from the application: what the page shows may still be right, and trying again may help. */
const unanswered = (error?: ApiError) => Boolean(error && (error.status === 0 || error.status >= 500));

export interface ApiState<T> {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
}

/**
 * Loads `path` from the API, and again whenever refreshData() is called. A null path loads nothing. When a reload gets
 * no answer, the page keeps what it shows, with whatever is half typed in it, and tries again by itself.
 */
export function useApi<T>(path: string | null): ApiState<T> & { reload: () => void } {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    path: string;
    data?: T;
    error?: ApiError;
    failures?: number;
  } | null>(null);
  const key = path === null ? null : `${path}#${version}`;
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    window.addEventListener(REFRESH_EVENT, reload);
    return () => window.removeEventListener(REFRESH_EVENT, reload);
  }, [reload]);

  useEffect(() => {
    if (key === null || path === null) return;
    let cancelled = false;
    apiGet<T>(path).then(
      (data) => !cancelled && setResult({ key, path, data }),
      (reason: unknown) => {
        if (cancelled) return;
        const error = reason instanceof ApiError ? reason : new ApiError("Something went wrong.", 0);
        setResult((before) => {
          const same = unanswered(error) && before?.path === path ? before : null;
          return { key, path, error, data: same?.data, failures: (same?.failures ?? 0) + 1 };
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, path]);

  const current = result?.key === key ? result : null;
  const retryIn = unanswered(current?.error) ? Math.min(3000 * (current?.failures ?? 1), 30_000) : null;
  useEffect(() => {
    if (retryIn === null) return;
    const timer = setTimeout(reload, retryIn);
    window.addEventListener("online", reload);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", reload);
    };
  }, [retryIn, key, reload]);

  // While reloading the same path, keep showing the previous data rather than a blank page.
  const shown = current ?? (result?.path === path ? result : null);
  const error = current || unanswered(shown?.error) ? shown?.error : undefined;
  return { data: shown?.data, error, loading: !current, reload };
}
