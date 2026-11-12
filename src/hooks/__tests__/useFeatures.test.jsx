import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

// The features a session uses: read from GET /licenses/features (every
// role), checked with the licence server at sign-in, and updated in the
// running session when they change
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
const auth = vi.hoisted(() => ({ user: { id: 'u1', role: 'cashier', permissions: ['pos.access'] } }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: auth.user, organizationId: 'o1' }),
}));

import { FeaturesProvider, useFeatures } from '../useFeatures';
import { useFeature } from '../useFeature';
import {
  clearFeatureCache,
  notifyFeaturesChanged,
  reloadFeatureConfigIfChanged,
  getFeatureConfig,
} from '@/config/features';

let backend;

function useBackend({ features, check = () => ({ checking: false, runId: 1, result: { id: 1, outcome: 'throttled', changed: false } }) }) {
  backend = { features, check, posts: [], gets: [] };
  api.get.mockImplementation(async (path) => {
    backend.gets.push(path);
    if (path === '/licenses/features') return { success: true, data: { features: backend.features } };
    if (path === '/licenses/current') return { success: true, data: null };
    if (path === '/licenses/check') return { success: true, data: backend.check() };
    if (path.startsWith('/system-settings')) throw Object.assign(new Error('Forbidden'), { status: 403 });
    throw new Error(`Unexpected GET ${path}`);
  });
  api.post.mockImplementation(async (path, body) => {
    backend.posts.push([path, body]);
    if (path === '/licenses/check') return { success: true, data: await backend.check() };
    throw new Error(`Unexpected POST ${path}`);
  });
}

function Till() {
  const { features } = useFeatures();
  const { isEnabled: cartHolding } = useFeature('cartHolding');
  return (
    <div>
      <span data-testid="context">{features.barcodeScanning ? 'scanner on' : 'scanner off'}</span>
      <span data-testid="hook">{cartHolding ? 'hold on' : 'hold off'}</span>
    </div>
  );
}

const renderTill = () =>
  render(
    <FeaturesProvider>
      <Till />
    </FeaturesProvider>
  );

describe('Features in a session', () => {
  beforeEach(() => {
    clearFeatureCache();
    api.get.mockReset();
    api.post.mockReset();
    auth.user = { id: 'u1', role: 'cashier', permissions: ['pos.access'] };
  });

  it('gives a cashier\'s till the pharmacy\'s real features (not the built-in Basic plan)', async () => {
    useBackend({ features: { barcodeScanning: true, cartHolding: true } });

    renderTill();

    await waitFor(() => expect(screen.getByTestId('context')).toHaveTextContent('scanner on'));
    await waitFor(() => expect(screen.getByTestId('hook')).toHaveTextContent('hold on'));
    expect(backend.gets.some((path) => path.startsWith('/system-settings'))).toBe(false);
  });

  it('checks the licence in the background after the features are shown', async () => {
    let answer;
    useBackend({
      features: { barcodeScanning: true, cartHolding: true },
      check: () => new Promise((resolve) => (answer = resolve)),
    });

    renderTill();

    await waitFor(() => expect(screen.getByTestId('context')).toHaveTextContent('scanner on'));
    await waitFor(() => expect(backend.posts).toContainEqual(['/licenses/check', {}]));
    // A cashier doesn't apply the free plan (it needs settings permission)
    expect(backend.gets).not.toContain('/licenses/current');
    await act(async () => answer({ checking: false, runId: 1, result: { id: 1, outcome: 'valid', changed: false } }));
  });

  it('removes the licence key an earlier version kept in browser storage, at every sign-in', async () => {
    // A licensed PC updated from 1.1.0 (the licence row exists)
    useBackend({ features: { barcodeScanning: true } });
    auth.user = { id: 'u0', role: 'admin', permissions: [] };
    api.get.mockImplementation(async (path) => {
      if (path === '/licenses/features') return { success: true, data: { features: backend.features } };
      if (path === '/licenses/current') return { success: true, data: { id: 'l1', status: 'active' } };
      if (path === '/licenses/check') return { success: true, data: backend.check() };
      throw new Error(`Unexpected GET ${path}`);
    });

    renderTill();

    await waitFor(() => expect(screen.getByTestId('context')).toHaveTextContent('scanner on'));
    expect(localStorage.removeItem).toHaveBeenCalledWith('pms_license_key');
    await waitFor(() => expect(backend.posts).toContainEqual(['/licenses/check', {}]));
  });

  it('updates the sidebar and the till when the licence check changed the features', async () => {
    useBackend({
      features: { barcodeScanning: true, cartHolding: true },
      check: () => {
        // The plan no longer includes cart holding or the scanner
        backend.features = { barcodeScanning: false, cartHolding: false };
        return { checking: false, runId: 1, result: { id: 1, outcome: 'valid', changed: true } };
      },
    });

    renderTill();

    await waitFor(() => expect(screen.getByTestId('hook')).toHaveTextContent('hold off'));
    expect(screen.getByTestId('context')).toHaveTextContent('scanner off');
  });

  it('updates every useFeature when the features change in the session', async () => {
    useBackend({ features: { barcodeScanning: true, cartHolding: true } });
    renderTill();
    await waitFor(() => expect(screen.getByTestId('hook')).toHaveTextContent('hold on'));

    act(() => notifyFeaturesChanged({ barcodeScanning: true, cartHolding: false }));

    await waitFor(() => expect(screen.getByTestId('hook')).toHaveTextContent('hold off'));
    expect(screen.getByTestId('context')).toHaveTextContent('scanner on');
  });

  it('picks up features the backend changed while the app is open', async () => {
    useBackend({ features: { cartHolding: true } });
    expect((await getFeatureConfig()).cartHolding).toBe(true);
    const changed = vi.fn();
    window.addEventListener('adurofie:features-changed', changed);

    try {
      expect(await reloadFeatureConfigIfChanged()).toBe(false);
      backend.features = { cartHolding: false };
      expect(await reloadFeatureConfigIfChanged()).toBe(true);
      expect((await getFeatureConfig()).cartHolding).toBe(false);
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('adurofie:features-changed', changed);
    }
  });
});
