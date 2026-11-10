import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('@/services/plans', () => ({
  getPlanComparison: vi.fn(),
  getPlanComparisonSync: vi.fn(),
}));

import { getPlanComparison, getPlanComparisonSync } from '@/services/plans';
import { usePlanComparison } from '../usePlanComparison';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('usePlanComparison', () => {
  beforeEach(() => {
    getPlanComparison.mockReset();
    getPlanComparisonSync.mockReset();
    getPlanComparisonSync.mockReturnValue({ source: 'cache', plans: [], groups: [] });
  });

  it('shows the last answer straight away, then the licence server\'s', async () => {
    getPlanComparison.mockResolvedValue({ source: 'server', plans: [], groups: [] });
    const { result } = renderHook(() => usePlanComparison());

    expect(result.current.comparison.source).toBe('cache');
    await act(() => result.current.refresh());

    expect(result.current.comparison.source).toBe('server');
    expect(result.current.refreshing).toBe(false);
  });

  it('keeps the latest refresh when an older one answers last', async () => {
    const older = deferred();
    const newer = deferred();
    getPlanComparison.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { result } = renderHook(() => usePlanComparison());

    let first;
    let second;
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
    });
    expect(result.current.refreshing).toBe(true);

    await act(async () => {
      newer.resolve({ source: 'server', id: 'newer', plans: [], groups: [] });
      await second;
    });
    expect(result.current.comparison.id).toBe('newer');
    expect(result.current.refreshing).toBe(false);

    await act(async () => {
      older.resolve({ source: 'cache', id: 'older', plans: [], groups: [] });
      expect(await first).toBeNull();
    });
    expect(result.current.comparison.id).toBe('newer');
    expect(result.current.refreshing).toBe(false);
  });
});
