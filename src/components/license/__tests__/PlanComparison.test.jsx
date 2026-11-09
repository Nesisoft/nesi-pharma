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

import { PlanComparison } from '../PlanComparison';
import { normalizePlans } from '@/services/plans';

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
    render(<PlanComparison comparison={comparison} currentTier="GOLD_TIER" />);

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

    rerender(<PlanComparison comparison={{ ...comparison, source: 'builtin' }} />);
    expect(screen.getByText(/The plans on offer may differ/)).toBeInTheDocument();

    rerender(<PlanComparison comparison={comparison} />);
    expect(screen.queryByText(/couldn't be reached/)).not.toBeInTheDocument();
  });
});
