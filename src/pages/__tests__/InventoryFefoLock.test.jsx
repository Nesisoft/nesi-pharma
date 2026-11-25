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

// A pharmacist: may open Settings, may not save it
const PHARMACIST = ['inventory.view', 'settings.view'];
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    userId: 'u1',
    branchId: 'b1',
    organizationId: 'o1',
    user: { id: 'u1' },
    hasPermission: (...keys) => keys.some((key) => PHARMACIST.includes(key)),
  }),
}));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({ hasFefoRecommendations: false, isFeatureEnabled: () => true }),
}));
vi.mock('@/hooks/useBarcodeScanner', () => ({
  useBarcodeScanner: () => ({ isScanning: false, scannerEnabled: false, toggleScanner: vi.fn() }),
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
vi.mock('@/services/reports', () => ({ getFEFORecommendations: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
// What the pharmacy's plan includes, for the locked card's message
vi.mock('@/services/license', () => ({ getCurrentLicense: vi.fn() }));
vi.mock('@/services/licenseApi', () => ({ getLicensePlans: vi.fn(async () => { throw new Error('offline'); }) }));

import { Inventory } from '../Inventory';
import { getCurrentLicense } from '@/services/license';
import { builtinPlan } from '@/config/builtinPlans';
import { clearPlanEntitlement } from '@/services/upgradeHints';

describe('Inventory page: FEFO recommendations locked', () => {
  beforeEach(() => {
    clearPlanEntitlement();
    api.get.mockResolvedValue({ success: true, data: [] });
  });

  it('tells a Standard pharmacy FEFO is in the Professional plan, not "Standard or higher"', async () => {
    getCurrentLicense.mockResolvedValue({ licensed: true, planCode: 'standard', features: builtinPlan('STANDARD').features, featuresKnown: true });
    render(
      <MemoryRouter>
        <Inventory />
      </MemoryRouter>
    );

    expect(await screen.findByText('FEFO Recommendations is included in the Professional plan.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/settings?tab=license');
    expect(screen.queryByText(/Standard or Higher/i)).toBeNull();
  });
});
