import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// jsdom has no matchMedia; the theme code in components/common reads it on import
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
});

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));

import { PlanComparison } from '../PlanComparison';
import { normalizePlans } from '@/services/plans';
import { getCurrentLicense } from '@/services/license';

const comparison = {
  ...normalizePlans({
    plans: [
      { code: 'BASIC', name: 'Basic', limits: { maxUsers: 1, maxBranches: 1, maxProducts: 500 }, features: { backupRestore: false } },
      { code: 'GOLD_TIER', name: 'Gold', limits: { maxUsers: 10, maxBranches: 3, maxProducts: -1 }, features: { backupRestore: true } },
      { code: 'ENTERPRISE', name: 'Enterprise', limits: { maxUsers: -1, maxBranches: -1, maxProducts: -1 }, features: { backupRestore: true } },
    ],
    features: [{ key: 'backupRestore', name: 'Backup & Restore', description: 'Database backup and restore', category: 'system' }],
  }),
  source: 'server',
  fetchedAt: '2026-11-09T10:00:00Z',
};

describe('PlanComparison', () => {
  it('shows one column per plan from the admin platform, with ticks per plan', () => {
    render(<PlanComparison comparison={comparison} license={{ tier: 'basic', planCode: 'gold_tier' }} />);

    // Plan cards, with limits and the current plan marked
    expect(screen.getByTestId('plan-gold_tier')).toHaveTextContent('Current Plan');
    expect(screen.getByTestId('plan-gold_tier')).toHaveTextContent('Unlimited products');
    expect(screen.getByTestId('plan-basic')).toHaveTextContent('1 user');
    expect(screen.getByTestId('plan-basic')).toHaveTextContent('1 branch');
    expect(screen.getByTestId('plan-basic')).not.toHaveTextContent('branche');
    expect(screen.getByTestId('plan-enterprise')).toHaveTextContent('Unlimited users');

    // Table header has the three plans
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Feature', 'Basic', 'Gold', 'Enterprise']);

    // Expand the group to see the feature row
    const group = screen.getByRole('button', { name: /Security & system/ });
    expect(group).toHaveTextContent('Not in Basic');
    fireEvent.click(group);
    expect(screen.getByText('Backup & Restore')).toBeInTheDocument();
    expect(screen.getByLabelText('Not in Basic')).toBeInTheDocument();
    expect(screen.getByLabelText('Included in Gold')).toBeInTheDocument();
    expect(screen.getByLabelText('Included in Enterprise')).toBeInTheDocument();
  });

  it('says when the plans may be out of date, and can try again', () => {
    const onRefresh = vi.fn();
    const { rerender } = render(<PlanComparison comparison={{ ...comparison, source: 'cache' }} onRefresh={onRefresh} />);

    expect(screen.getByText(/these are the plans as of/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(onRefresh).toHaveBeenCalled();

    // The built-in plans say when they were recorded (the plans snapshot)
    const recordedAt = '2026-11-17T07:59:48.393Z';
    rerender(<PlanComparison comparison={{ ...comparison, source: 'builtin', fetchedAt: recordedAt }} />);
    expect(
      screen.getByText(
        `The licence server couldn't be reached, so these are the plans built into the app as of ${new Date(recordedAt).toLocaleDateString()}. The plans on offer may have changed since.`
      )
    ).toBeInTheDocument();
    // ...and still read well without a date
    rerender(<PlanComparison comparison={{ ...comparison, source: 'builtin', fetchedAt: null }} />);
    expect(screen.getByText(/these are the plans built into the app\. The plans on offer may have changed since\./)).toBeInTheDocument();

    rerender(<PlanComparison comparison={comparison} />);
    expect(screen.queryByText(/couldn't be reached/)).not.toBeInTheDocument();
  });

  it('does not say the server can\'t be reached while it is still being checked', () => {
    render(<PlanComparison comparison={{ ...comparison, source: 'cache' }} onRefresh={vi.fn()} refreshing />);

    expect(screen.getByRole('status')).toHaveTextContent('Checking the licence server for the latest plans');
    expect(screen.queryByText(/couldn't be reached/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });

  it('marks the current plan from the licence as getCurrentLicense gives it (what Settings passes)', async () => {
    // A custom-plan licence: its legacy tier is basic, its plan GOLD_TIER
    api.get.mockResolvedValue({
      success: true,
      data: { id: 'l1', tier: 'basic', plan_code: 'gold_tier', status: 'active', features: {}, limits: {} },
    });

    render(<PlanComparison comparison={comparison} license={await getCurrentLicense()} />);

    expect(screen.getByTestId('plan-gold_tier')).toHaveTextContent('Current Plan');
    expect(screen.getByTestId('plan-basic')).not.toHaveTextContent('Current Plan');
  });

  it('marks a licence stored before plan codes by its tier', () => {
    render(<PlanComparison comparison={comparison} license={{ tier: 'enterprise' }} />);

    expect(screen.getByTestId('plan-enterprise')).toHaveTextContent('Current Plan');
  });
});
