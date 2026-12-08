import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, renderHook, waitFor, act } from '@testing-library/react';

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

const lock = vi.hoisted(() => ({ getCloudLock: vi.fn() }));
vi.mock('@/services/cloudLink', () => lock);
const place = vi.hoisted(() => ({ cloud: false }));
vi.mock('@/api/cloud', () => ({ isCloud: () => place.cloud }));

import { useCloudLock, UNLOCKED, CLOUD_LOCK_REFRESH_MS } from '@/hooks/useCloudLock';
import { CloudLockNotice } from '@/components/cloud/CloudLockNotice';

const OFFLINE = { throughCloud: true, locked: true, code: 'CLOUD_UNREACHABLE', message: "This PC can't reach the cloud at the moment." };

describe('useCloudLock', () => {
  beforeEach(() => {
    lock.getCloudLock.mockReset();
    place.cloud = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is locked while this PC says it can't reach the cloud, and asks again every 30 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    lock.getCloudLock.mockResolvedValueOnce(OFFLINE).mockResolvedValueOnce({ throughCloud: true, locked: false, code: null, message: null });
    const { result } = renderHook(() => useCloudLock());
    expect(result.current).toEqual(UNLOCKED);
    await waitFor(() => expect(result.current.locked).toBe(true));
    expect(result.current.message).toBe(OFFLINE.message);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLOUD_LOCK_REFRESH_MS);
    });
    await waitFor(() => expect(result.current.locked).toBe(false));
    expect(lock.getCloudLock).toHaveBeenCalledTimes(2);
  });

  it("isn't locked when this PC can't be asked, nor on the cloud itself (never asked there)", async () => {
    lock.getCloudLock.mockRejectedValue(new Error('Route GET /cloud/lock not found'));
    const { result } = renderHook(() => useCloudLock());
    await waitFor(() => expect(lock.getCloudLock).toHaveBeenCalled());
    expect(result.current).toEqual(UNLOCKED);

    lock.getCloudLock.mockReset();
    place.cloud = true;
    const onCloud = renderHook(() => useCloudLock());
    expect(onCloud.result.current).toEqual(UNLOCKED);
    expect(lock.getCloudLock).not.toHaveBeenCalled();
  });
});

describe('CloudLockNotice', () => {
  it('says why when locked, and nothing otherwise', () => {
    const { rerender, container } = render(<CloudLockNotice lock={UNLOCKED} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<CloudLockNotice lock={OFFLINE} />);
    expect(screen.getByText('Saved on the cloud first')).toBeInTheDocument();
    expect(screen.getByText(OFFLINE.message)).toBeInTheDocument();
  });
});
