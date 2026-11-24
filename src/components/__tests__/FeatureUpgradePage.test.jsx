import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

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

// The signed-in user's permissions (admins have them all)
const auth = vi.hoisted(() => ({ isAdmin: true, permissions: [] }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    isAdmin: auth.isAdmin,
    hasPermission: (...keys) => auth.isAdmin || keys.some((key) => auth.permissions.includes(key)),
  }),
}));
// What the pharmacy's plan includes (GET /licenses/current)
vi.mock('@/services/license', () => ({ getCurrentLicense: vi.fn() }));
// The plans list: never the network in tests (the built-in plans are used)
vi.mock('@/services/licenseApi', () => ({ getLicensePlans: vi.fn(async () => { throw new Error('offline'); }) }));

import { getCurrentLicense } from '@/services/license';
import { clearPlanEntitlement } from '@/services/upgradeHints';
import { resetStalePlansRefresh } from '@/services/plans';
import { builtinPlan } from '@/config/builtinPlans';
import { FeatureUpgradePage } from '../common/FeatureUpgradePage';
import { FeatureLockedHint } from '../common/FeatureLockedHint';

// A PC without a licence: the free plan (expiry and low-stock alerts included)
const freePlan = () => ({ licensed: false, planCode: 'basic', features: builtinPlan('BASIC').features, featuresKnown: true });
const professional = () => ({ licensed: true, planCode: 'professional', features: builtinPlan('PROFESSIONAL').features, featuresKnown: true });

function Where() {
  const location = useLocation();
  return <div data-testid="where">{`${location.pathname}${location.search}`}</div>;
}

function renderLocked(element) {
  return render(
    <MemoryRouter initialEntries={['/locked']}>
      <Routes>
        <Route path="/locked" element={element} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Locked feature messages', () => {
  beforeEach(() => {
    auth.isAdmin = true;
    auth.permissions = [];
    clearPlanEntitlement();
    resetStalePlansRefresh();
    getCurrentLicense.mockReset();
  });

  describe('FeatureUpgradePage', () => {
    it('names the plan that includes the feature and sends an admin to the plans, not to the Pharmacy Info tab', async () => {
      getCurrentLicense.mockResolvedValue(freePlan());
      renderLocked(<FeatureUpgradePage feature="cashReconciliation" featureName="Cash Reconciliation" />);

      expect(await screen.findByText('Cash Reconciliation is included in the Standard plan.')).toBeInTheDocument();
      expect(screen.getByText('Cash Reconciliation Not Available')).toBeInTheDocument();
      expect(screen.queryByText(/Standard, Professional, and Enterprise|paid plans|or higher/i)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /see plans/i }));
      expect(screen.getByTestId('where')).toHaveTextContent('/settings?tab=license');
    });

    it('tells a free-plan pharmacy that a free feature is switched off instead of asking it to buy a plan', async () => {
      // Stock adjustments are in the free plan; the page only shows when they are off
      getCurrentLicense.mockResolvedValue(freePlan());
      renderLocked(<FeatureUpgradePage feature="stockAdjustments" featureName="Stock Adjustments" />);

      expect(
        await screen.findByText('Stock Adjustments is included in your plan but is switched off on this PC.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/Standard|Professional|upgrade/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /see plans|switch it on/i })).not.toBeInTheDocument();
      // Settings > License (online) applies the free plan, which switches them on
      fireEvent.click(screen.getByRole('button', { name: 'Open Settings > License' }));
      expect(screen.getByTestId('where')).toHaveTextContent('/settings?tab=license');
    });

    it('gives a user who can\'t open Settings no link, only what to ask the administrator', async () => {
      auth.isAdmin = false;
      auth.permissions = ['pos.access'];
      getCurrentLicense.mockResolvedValue(freePlan());
      renderLocked(<FeatureUpgradePage feature="cashReconciliation" featureName="Cash Reconciliation" />);

      expect(await screen.findByText('Ask your administrator about the Standard plan.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /see plans/i })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /go to dashboard/i })).toBeInTheDocument();
    });

    it('shows no message until the pharmacy\'s plan is known, so it never names a wrong plan', async () => {
      getCurrentLicense.mockImplementation(() => new Promise(() => {}));
      renderLocked(<FeatureUpgradePage feature="cashReconciliation" featureName="Cash Reconciliation" />);

      expect(screen.getByText('Cash Reconciliation Not Available')).toBeInTheDocument();
      await waitFor(() => expect(getCurrentLicense).toHaveBeenCalled());
      expect(screen.queryByText(/included in/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /see plans/i })).not.toBeInTheDocument();
    });
  });

  describe('FeatureLockedHint', () => {
    it('links an admin to Settings > Features for a feature the plan includes but is switched off', async () => {
      getCurrentLicense.mockResolvedValue(professional());
      renderLocked(<FeatureLockedHint feature="auditLog" />);

      expect(await screen.findByText('Audit Logging is switched off in Settings > Features.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Switch it on' })).toHaveAttribute('href', '/settings?tab=features');
    });

    it('asks a pharmacist without settings.edit_general to ask the administrator to switch it on', async () => {
      auth.isAdmin = false;
      auth.permissions = ['settings.view', 'settings.manage_features'];
      getCurrentLicense.mockResolvedValue(professional());
      renderLocked(<FeatureLockedHint feature="auditLog" />);

      expect(
        await screen.findByText('Audit Logging is switched off in Settings > Features. Ask your administrator to switch it on.')
      ).toBeInTheDocument();
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
    });

    it('gives no link to a user who can\'t open Settings, whatever else they may do', async () => {
      auth.isAdmin = false;
      auth.permissions = ['settings.edit_general'];
      getCurrentLicense.mockResolvedValue(professional());
      renderLocked(<FeatureLockedHint feature="auditLog" />);

      expect(
        await screen.findByText('Audit Logging is switched off in Settings > Features. Ask your administrator to switch it on.')
      ).toBeInTheDocument();
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
    });
  });
});
