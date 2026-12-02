import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ isAdmin: true, hasPermission: () => true }),
}));
// The pharmacy's features (FeaturesProvider)
const features = vi.hoisted(() => ({ loading: false, enabled: {} }));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({
    loading: features.loading,
    isFeatureEnabled: (key) => features.enabled[key] ?? false,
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
import { PlanFeaturePage } from '../common/PlanFeaturePage';

// A Standard pharmacy: no suppliers (in Professional and Enterprise)
const standard = () => ({ licensed: true, planCode: 'standard', features: builtinPlan('STANDARD').features, featuresKnown: true });

// A page that starts loading its data as soon as it shows
const mounted = vi.fn();
function SuppliersPage() {
  mounted();
  return <h1>Suppliers list</h1>;
}

function renderGate() {
  return render(
    <MemoryRouter>
      <PlanFeaturePage feature="suppliers">
        <SuppliersPage />
      </PlanFeaturePage>
    </MemoryRouter>
  );
}

describe('PlanFeaturePage', () => {
  beforeEach(() => {
    features.loading = false;
    features.enabled = {};
    mounted.mockReset();
    clearPlanEntitlement();
    resetStalePlansRefresh();
    getCurrentLicense.mockReset();
    getCurrentLicense.mockResolvedValue(standard());
  });

  it('shows the page when the plan includes its feature', () => {
    features.enabled = { suppliers: true };
    renderGate();

    expect(screen.getByText('Suppliers list')).toBeInTheDocument();
    expect(screen.queryByText(/Not Available/)).not.toBeInTheDocument();
  });

  it('shows the upgrade page, naming the plan that has it, instead of a page whose requests are refused', async () => {
    renderGate();

    expect(await screen.findByText('Supplier Management is included in the Professional plan.')).toBeInTheDocument();
    expect(screen.getByText('Supplier Management Not Available')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /see plans/i })).toBeInTheDocument();
    expect(mounted).not.toHaveBeenCalled();
  });

  it('shows neither while the features are still being read', () => {
    features.loading = true;
    const { container } = renderGate();

    expect(container).toBeEmptyDOMElement();
    expect(mounted).not.toHaveBeenCalled();
  });
});
