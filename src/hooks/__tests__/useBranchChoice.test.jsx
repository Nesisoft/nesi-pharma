import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

// Which branch a page shows (cloud phase 4, owner's decisions 2026-12-09):
// the Dashboard and Reports offer every branch added up; lists one branch at
// a time, the user's own by default. Only on the cloud, for users who may
// see every branch, in a pharmacy with more than one active branch.

const auth = vi.hoisted(() => ({ permissions: [], branchId: 'b-main' }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    branchId: auth.branchId,
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
const cloud = vi.hoisted(() => ({ on: true }));
vi.mock('@/api/cloud', async (importOriginal) => ({ ...(await importOriginal()), isCloud: () => cloud.on }));
const branches = vi.hoisted(() => ({ list: [] }));
vi.mock('@/services/branches', () => ({ listActiveBranches: vi.fn(async () => branches.list) }));

import { useListBranch } from '../useListBranch';
import { useReportBranch } from '../useReportBranch';
import { listActiveBranches } from '@/services/branches';

const MAIN = { id: 'b-main', name: 'Main' };
const KUMASI = { id: 'b-ksi', name: 'Kumasi' };

describe('The branch a page shows', () => {
  let saved;
  beforeEach(() => {
    // src/test/setup.js makes localStorage a mock: keep what is saved
    saved = {};
    localStorage.getItem.mockImplementation((key) => saved[key] ?? null);
    localStorage.setItem.mockImplementation((key, value) => {
      saved[key] = String(value);
    });
    cloud.on = true;
    auth.permissions = ['reports.view_all_branches'];
    auth.branchId = 'b-main';
    branches.list = [MAIN, KUMASI];
    listActiveBranches.mockClear();
  });

  it("lets a list show another branch, the user's own by default, and keeps the choice", async () => {
    const { result } = renderHook(() => useListBranch());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.canPick).toBe(true);
    expect(result.current.branch).toBeNull();
    expect(result.current.otherBranch).toBeNull();
    expect(result.current.ownBranchId).toBe('b-main');

    act(() => result.current.setBranch('b-ksi'));
    expect(result.current.branch).toBe('b-ksi');
    expect(result.current.otherBranch).toEqual(KUMASI);
    expect(saved.list_branch).toBe('b-ksi');
    // The reports keep their own choice
    expect(saved.report_branch).toBeUndefined();

    // Their own branch chosen: as if nothing were (nothing is sent)
    act(() => result.current.setBranch('b-main'));
    expect(result.current.branch).toBeNull();
    expect(result.current.otherBranch).toBeNull();
  });

  it('never gives a list every branch, nor a branch that is no longer active', async () => {
    saved.list_branch = 'all';
    const { result, rerender } = renderHook(() => useListBranch());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.branch).toBeNull();

    saved.list_branch = 'b-closed';
    rerender();
    const again = renderHook(() => useListBranch());
    await waitFor(() => expect(again.result.current.ready).toBe(true));
    expect(again.result.current.branch).toBeNull();
  });

  it('opens the reports on every branch added up', async () => {
    const { result } = renderHook(() => useReportBranch());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.branch).toBe('all');
    expect(result.current.otherBranch).toBeNull();
  });

  it('offers no choice off the cloud, without the permission, or with one branch', async () => {
    cloud.on = false;
    let hook = renderHook(() => useListBranch());
    expect(hook.result.current).toMatchObject({ canPick: false, branch: null, ready: true });

    cloud.on = true;
    auth.permissions = [];
    hook = renderHook(() => useListBranch());
    expect(hook.result.current).toMatchObject({ canPick: false, branch: null, ready: true });
    expect(listActiveBranches).not.toHaveBeenCalled();

    auth.permissions = ['reports.view_all_branches'];
    branches.list = [MAIN];
    saved.list_branch = 'b-ksi';
    hook = renderHook(() => useListBranch());
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    expect(hook.result.current).toMatchObject({ canPick: false, branch: null, otherBranch: null });
  });
});
