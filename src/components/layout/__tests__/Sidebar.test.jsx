// The menu keeps Cash Reconciliation while a till is open and the feature is
// switched off (the plan, licence enforcement or Settings > Features), so the
// till can still be closed
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const features = vi.hoisted(() => ({ on: new Set() }));
vi.mock('@/hooks/useFeature', () => ({
  useFeature: (name) => ({ isEnabled: features.on.has(name), loading: false }),
}));
const auth = vi.hoisted(() => ({ permissions: ['pos.access'] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'u1' },
    branchId: 'b1',
    hasPermission: (...required) => required.some((permission) => auth.permissions.includes(permission)),
  }),
}));
vi.mock('@/services/cashReconciliation', () => ({ hasTillToClose: vi.fn() }));
// The app icon comes from public/ (Vite serves it; the tests have no public folder)
vi.mock('/icon.png', () => ({ default: 'icon.png' }));

import { hasTillToClose } from '@/services/cashReconciliation';
import { FEATURES } from '@/config/features';
import { Sidebar } from '../Sidebar';

const renderSidebar = () =>
  render(
    <MemoryRouter>
      <Sidebar isOpen />
    </MemoryRouter>
  );

describe('Sidebar: Cash Reconciliation', () => {
  beforeEach(() => {
    features.on = new Set();
    auth.permissions = ['pos.access'];
    hasTillToClose.mockReset();
  });

  it('is in the menu when the feature is on, without looking for open tills', async () => {
    features.on = new Set([FEATURES.MODULES.CASH_RECONCILIATION]);

    renderSidebar();

    expect(screen.getByRole('button', { name: 'Cash Reconciliation' })).toBeInTheDocument();
    expect(hasTillToClose).not.toHaveBeenCalled();
  });

  it('stays in the menu while the feature is off and a till is still open', async () => {
    hasTillToClose.mockResolvedValue(true);

    renderSidebar();

    expect(await screen.findByRole('button', { name: 'Cash Reconciliation' })).toBeInTheDocument();
    expect(hasTillToClose).toHaveBeenCalledWith({ branchId: 'b1', userId: 'u1', canUseTill: true, canCloseOthers: false });
  });

  it('is not in the menu when the feature is off and no till is open', async () => {
    hasTillToClose.mockResolvedValue(false);

    renderSidebar();

    await waitFor(() => expect(hasTillToClose).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Cash Reconciliation' })).not.toBeInTheDocument();
  });

  it('looks for other users\' open tills for someone who closes them', async () => {
    auth.permissions = ['cash_sessions.view_all', 'cash_sessions.close_others'];
    hasTillToClose.mockResolvedValue(true);

    renderSidebar();

    expect(await screen.findByRole('button', { name: 'Cash Reconciliation' })).toBeInTheDocument();
    expect(hasTillToClose).toHaveBeenCalledWith({ branchId: 'b1', userId: 'u1', canUseTill: false, canCloseOthers: true });
  });
});
