import { useCallback, useEffect, useRef, useState } from 'react';
import { authenticatedFetch } from '@/lib/api-client.js';
import { toast } from '@/lib/toast.jsx';

const CONCURRENCY = 2;

/**
 * Loads "פתוחים מחודשים קודמים" (stage 7 S7, owner decision 2026-12-17: loaded on every entry, never
 * cached). First the months that may be open, then each month's balances, oldest first, two at a time,
 * so the screen shows real progress and a fund's line as soon as its months are in. `reload` starts
 * over; `retryFailed` loads again only the months that failed. A result of an earlier load is dropped.
 */
export function useHmoOpenMonths({ session, orgId, enabled = true }) {
  const [candidates, setCandidates] = useState(null);
  const [results, setResults] = useState(() => new Map());
  const [candidatesFailed, setCandidatesFailed] = useState(false);
  const generation = useRef(0);

  const loadMonths = useCallback(async (months, run) => {
    const queue = [...months];
    let reported = false;
    const worker = async () => {
      while (queue.length > 0) {
        const month = queue.shift();
        let result;
        try {
          result = await authenticatedFetch('billing', { session, params: { org_id: orgId, view: 'hmo_month_balances', month } });
        } catch (error) {
          console.error('Failed to load an open month', month, error);
          if (!reported && generation.current === run) {
            reported = true;
            toast.apiError(error, { fallback: 'בדיקת החודשים הקודמים לא הושלמה.' });
          }
          result = 'error';
        }
        if (generation.current !== run) return;
        setResults((previous) => new Map(previous).set(month, result));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  }, [orgId, session]);

  const reload = useCallback(async () => {
    if (!enabled || !orgId || !session) return;
    generation.current += 1;
    const run = generation.current;
    setCandidates(null);
    setResults(new Map());
    setCandidatesFailed(false);
    let payload;
    try {
      payload = await authenticatedFetch('billing', { session, params: { org_id: orgId, view: 'hmo_open_months' } });
    } catch (error) {
      console.error('Failed to load the open months', error);
      if (generation.current === run) {
        setCandidatesFailed(true);
        toast.apiError(error, { fallback: 'בדיקת החודשים הקודמים נכשלה.' });
      }
      return;
    }
    if (generation.current !== run) return;
    setCandidates(payload || { months: [], funds: [] });
    await loadMonths(payload?.months || [], run);
  }, [enabled, loadMonths, orgId, session]);

  const retryFailed = useCallback(async () => {
    if (candidatesFailed || !candidates) {
      await reload();
      return;
    }
    const run = generation.current;
    const failed = [...results.entries()].filter(([, value]) => value === 'error').map(([month]) => month);
    setResults((previous) => {
      const next = new Map(previous);
      failed.forEach((month) => next.delete(month));
      return next;
    });
    await loadMonths(failed, run);
  }, [candidates, candidatesFailed, loadMonths, reload, results]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { candidates, results, candidatesFailed, reload, retryFailed };
}
