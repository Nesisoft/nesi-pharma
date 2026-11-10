import { useCallback, useRef, useState } from 'react';
import { getPlanComparison, getPlanComparisonSync } from '@/services/plans';

/**
 * The plans on offer (Settings > License): shown straight away from the
 * licence server's last answer (or the built-in table), then refreshed from
 * the server. Only the latest refresh updates the page, so a slow answer
 * can't replace a newer one.
 */
export function usePlanComparison() {
  const [comparison, setComparison] = useState(() => getPlanComparisonSync());
  const [refreshing, setRefreshing] = useState(false);
  const latestRequest = useRef(0);

  // Resolves to the comparison now shown, or null if a newer refresh replaced it
  const refresh = useCallback(async () => {
    const request = ++latestRequest.current;
    setRefreshing(true);
    try {
      const next = await getPlanComparison();
      if (request !== latestRequest.current) return null;
      setComparison(next);
      return next;
    } finally {
      if (request === latestRequest.current) setRefreshing(false);
    }
  }, []);

  return { comparison, refreshing, refresh };
}

export default usePlanComparison;
