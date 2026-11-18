import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));

import api from '@/api/client';
import { useServerList } from '../useServerList';

const page = (rows, total = 120) => ({ success: true, data: rows, total, page: 1, limit: 50 });
const calls = () => api.get.mock.calls.map(([path, params]) => ({ path, ...params }));

describe('useServerList', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.get.mockResolvedValue(page([{ id: 'a' }, { id: 'b' }]));
  });

  it('asks the server for the first page with the filters, and keeps the total', async () => {
    const { result } = renderHook(() => useServerList('/products', { params: { status: 'active' } }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(calls()).toEqual([{ path: '/products', status: 'active', search: undefined, page: 1, limit: 50 }]);
    expect(result.current.rows).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(result.current.total).toBe(120);
    expect(result.current.pagerProps).toMatchObject({ page: 1, limit: 50, total: 120 });
  });

  it('goes back to page 1 when the filters change, with one request for the new filters', async () => {
    let params = { status: 'active' };
    const { result, rerender } = renderHook(() => useServerList('/products', { params }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setPage(3));
    await waitFor(() => expect(calls().at(-1)).toMatchObject({ page: 3 }));
    const before = api.get.mock.calls.length;

    params = { status: 'inactive' };
    rerender();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.page).toBe(1);
    expect(calls().slice(before)).toEqual([{ path: '/products', status: 'inactive', search: undefined, page: 1, limit: 50 }]);
  });

  it('searches on the server once typing pauses, from page 1', async () => {
    const { result } = renderHook(() => useServerList('/customers'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setPage(2));
    await waitFor(() => expect(calls().at(-1)).toMatchObject({ page: 2 }));

    act(() => result.current.setSearchTerm('  ama '));

    await waitFor(() => expect(calls().at(-1)).toMatchObject({ search: 'ama', page: 1 }));
    expect(calls().filter((call) => call.search === 'am')).toEqual([]);
  });

  it('ignores an older answer that arrives after a newer one', async () => {
    let releaseFirst;
    api.get.mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = () => resolve(page([{ id: 'old' }], 1)); }));
    api.get.mockResolvedValueOnce(page([{ id: 'new' }], 1));
    let params = { status: 'active' };
    const { result, rerender } = renderHook(() => useServerList('/products', { params }));

    params = { status: 'inactive' };
    rerender();
    await waitFor(() => expect(result.current.rows).toEqual([{ id: 'new' }]));
    releaseFirst();

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result.current.rows).toEqual([{ id: 'new' }]);
  });

  it('loads nothing while disabled, and reports an error without rows', async () => {
    const { result, rerender } = renderHook(({ enabled }) => useServerList('/users', { enabled }), { initialProps: { enabled: false } });
    expect(api.get).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);

    api.get.mockRejectedValueOnce(new Error('No permission'));
    rerender({ enabled: true });

    await waitFor(() => expect(result.current.error?.message).toBe('No permission'));
    expect(result.current.rows).toEqual([]);
    expect(result.current.total).toBe(0);
  });

  it('shapes rows with mapRow', async () => {
    const { result } = renderHook(() => useServerList('/products', { mapRow: (row) => ({ ...row, label: row.id.toUpperCase() }) }));
    await waitFor(() => expect(result.current.rows[0]).toEqual({ id: 'a', label: 'A' }));
  });
});
