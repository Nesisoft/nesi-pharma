import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// The common components pull in the theme store, which reads matchMedia at import time
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
});

// Every branch on the cloud's Dashboard (cloud phase 4, owner's decisions
// 2026-12-09): users who may see every branch pick one, or all of them
// added up (the default); everyone else, and every desktop PC, sees the
// user's own branch.

const auth = vi.hoisted(() => ({ permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    branchId: 'b-main',
    hasPermission: (...required) => required.some((p) => auth.permissions.includes(p)),
  }),
}));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ hasDashboardAnalytics: false }) }));
vi.mock('@/services/license', () => ({ getCurrentLicense: vi.fn() }));
vi.mock('@/services/licenseApi', () => ({ getLicensePlans: vi.fn(async () => { throw new Error('offline'); }) }));
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
const cloud = vi.hoisted(() => ({ on: true }));
vi.mock('@/api/cloud', async (importOriginal) => ({ ...(await importOriginal()), isCloud: () => cloud.on }));
const branches = vi.hoisted(() => ({ list: [] }));
vi.mock('@/services/branches', () => ({ listActiveBranches: vi.fn(async () => branches.list) }));

import { ROLE_DEFAULT_PERMISSIONS } from '../../../backend/src/constants/permissions.js';
import { Dashboard } from '../Dashboard';
import { listActiveBranches } from '@/services/branches';
import { getCurrentLicense } from '@/services/license';

const MAIN = { id: 'b-main', name: 'Main' };
const KUMASI = { id: 'b-ksi', name: 'Kumasi' };

const stats = {
  totalProducts: 12,
  lowStock: 0,
  outOfStock: 0,
  expiringSoon: 0,
  lowStockItems: [],
  todaySales: 25,
  todayGrossSales: 25,
  todayRefunds: 0,
  todayTransactions: 2,
  recentSales: [
    { id: 's1', sale_number: 'SL-MAIN-2026-0001', sale_date: '2026-12-09T09:00:00.000Z', total_amount: 10, payment_method: 'Cash', status: 'completed', branch_name: 'Main' },
    { id: 's2', sale_number: 'SL-KSI-2026-0001', sale_date: '2026-12-09T09:05:00.000Z', total_amount: 15, payment_method: 'Cash', status: 'completed', branch_name: 'Kumasi' },
  ],
};

function renderDashboard() {
  return render(
    <MemoryRouter>
      <Dashboard />
    </MemoryRouter>
  );
}

const statsAsked = () => api.get.mock.calls.filter(([path]) => path === '/reports/dashboard-stats').map(([, params]) => params);

describe('Dashboard: every branch on the cloud', () => {
  beforeEach(() => {
    // src/test/setup.js makes localStorage a mock: keep what is saved
    const saved = {};
    localStorage.getItem.mockImplementation((key) => saved[key] ?? null);
    localStorage.setItem.mockImplementation((key, value) => {
      saved[key] = String(value);
    });
    cloud.on = true;
    auth.permissions = [...ROLE_DEFAULT_PERMISSIONS.admin];
    branches.list = [MAIN, KUMASI];
    api.get.mockReset();
    api.get.mockResolvedValue({ success: true, data: stats });
    listActiveBranches.mockClear();
    listActiveBranches.mockImplementation(async () => branches.list);
    getCurrentLicense.mockResolvedValue(null);
  });

  it('adds every branch up at first, names each sale\'s branch, and shows one branch when picked', async () => {
    renderDashboard();
    expect(await screen.findByText(/Every branch added up/)).toBeInTheDocument();
    expect(statsAsked()).toEqual([{ branch_id: 'all' }]);
    const picker = screen.getByRole('combobox', { name: 'Branch' });
    expect(picker).toHaveValue('all');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['All branches', 'Main', 'Kumasi']);
    expect(screen.getByRole('columnheader', { name: 'Branch' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Kumasi' })).toBeInTheDocument();

    fireEvent.change(picker, { target: { value: KUMASI.id } });
    await waitFor(() => expect(statsAsked().at(-1)).toEqual({ branch_id: KUMASI.id }));
    expect(await screen.findByText(/Welcome back/)).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Branch' })).toBeNull();
    // Kept for the next visit
    expect(localStorage.getItem('report_branch')).toBe(KUMASI.id);
  });

  it('opens on the branch picked last, or on every branch if that one is gone', async () => {
    localStorage.setItem('report_branch', KUMASI.id);
    const { unmount } = renderDashboard();
    await waitFor(() => expect(statsAsked()).toEqual([{ branch_id: KUMASI.id }]));
    unmount();

    api.get.mockClear();
    localStorage.setItem('report_branch', 'a-closed-branch');
    renderDashboard();
    await waitFor(() => expect(statsAsked()).toEqual([{ branch_id: 'all' }]));
  });

  it("gives users who may see every branch the picker, and nobody else", async () => {
    auth.permissions = [...ROLE_DEFAULT_PERMISSIONS.pharmacist];
    const { unmount } = renderDashboard();
    await waitFor(() => expect(statsAsked()).toEqual([{}]));
    expect(screen.queryByRole('combobox', { name: 'Branch' })).toBeNull();
    expect(listActiveBranches).not.toHaveBeenCalled();
    unmount();

    api.get.mockClear();
    auth.permissions = [...ROLE_DEFAULT_PERMISSIONS.pharmacist, 'reports.view_all_branches'];
    renderDashboard();
    expect(await screen.findByRole('combobox', { name: 'Branch' })).toBeInTheDocument();
    await waitFor(() => expect(statsAsked()).toEqual([{ branch_id: 'all' }]));
  });

  it('shows no picker off the cloud, or for a pharmacy with one branch', async () => {
    cloud.on = false;
    const { unmount } = renderDashboard();
    await waitFor(() => expect(statsAsked()).toEqual([{}]));
    expect(screen.queryByRole('combobox', { name: 'Branch' })).toBeNull();
    expect(listActiveBranches).not.toHaveBeenCalled();
    unmount();

    api.get.mockClear();
    cloud.on = true;
    branches.list = [MAIN];
    renderDashboard();
    await waitFor(() => expect(statsAsked()).toEqual([{}]));
    expect(screen.queryByRole('combobox', { name: 'Branch' })).toBeNull();
  });
});
