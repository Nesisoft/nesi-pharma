import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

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

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

vi.mock('@/services/backup', async (importOriginal) => ({
  ...(await importOriginal()),
  getBackupStatus: vi.fn(),
  updateBackupSettings: vi.fn(),
}));

import { getBackupStatus, updateBackupSettings } from '@/services/backup';
import { BackupSettings } from '../BackupSettings';

function statusWith({ settings = {}, lastClose = null } = {}) {
  return {
    licensed: true,
    health: { state: 'ok', reasons: [] },
    settings: { automatic: true, onClose: true, intervalHours: 2, keepDays: 14, mirrorFolder: null, ...settings },
    choices: { intervalHours: [2, 4, 8, 12, 24], keepDays: { min: 3, max: 90 } },
    folders: { backups: 'C:\\Data\\backups', safetyCopies: 'C:\\Data\\safety-copies' },
    storage: { backupsBytes: 4096, freeBytes: null },
    backups: [],
    safetyCopies: [],
    lastRestore: null,
    lastClose,
    lastMirror: null,
    notices: [],
    mirror: null,
    running: null,
    nextDueAt: null,
  };
}

const closeCheckbox = () => screen.getByRole('checkbox', { name: 'Also back up when Adurofie closes' });

describe('BackupSettings: the backup when Adurofie closes', () => {
  beforeEach(() => {
    getBackupStatus.mockReset();
    updateBackupSettings.mockReset();
    updateBackupSettings.mockResolvedValue({});
  });

  it('is on by default, and says what happened at the last closing', async () => {
    getBackupStatus.mockResolvedValue(
      statusWith({ lastClose: { startedAt: '2026-11-16T20:14:00Z', at: '2026-11-16T20:14:04Z', ran: true, ok: true, durationMs: 4000 } })
    );

    render(<BackupSettings onShowPlans={vi.fn()} />);

    expect(await screen.findByText('Made in the background while Adurofie PMS is open, and when it closes')).toBeInTheDocument();
    expect(closeCheckbox()).toBeChecked();
    expect(closeCheckbox()).toBeEnabled();
    expect(screen.getByText(/Skipped if nothing was saved since the last backup/)).toBeInTheDocument();
    expect(screen.getByText(/^Last backup at closing: .* \(took 4 s\)\.$/)).toBeInTheDocument();
    // The old advice to use "Back up now" before closing is gone
    expect(screen.queryByText(/before\s+closing for the day/)).not.toBeInTheDocument();
  });

  it('can be switched off', async () => {
    getBackupStatus.mockResolvedValue(statusWith());
    render(<BackupSettings onShowPlans={vi.fn()} />);
    await screen.findByText('Also back up when Adurofie closes');

    fireEvent.click(closeCheckbox());

    await waitFor(() => expect(updateBackupSettings).toHaveBeenCalledWith({ onClose: false }));
  });

  it('is off, and can\'t be changed, while automatic backups are off', async () => {
    getBackupStatus.mockResolvedValue(
      statusWith({ settings: { automatic: false, onClose: true }, lastClose: { at: '2026-11-16T20:14:04Z', ran: false, ok: true, reason: 'no-changes' } })
    );

    render(<BackupSettings onShowPlans={vi.fn()} />);

    expect(await screen.findByText('Turn on automatic backups to use this.')).toBeInTheDocument();
    expect(closeCheckbox()).not.toBeChecked();
    expect(closeCheckbox()).toBeDisabled();
    expect(screen.getByText('Made in the background while Adurofie PMS is open')).toBeInTheDocument();
    expect(screen.queryByText(/No backup was needed when Adurofie closed/)).not.toBeInTheDocument();
  });

  it('says when the last backup at closing didn\'t finish', async () => {
    getBackupStatus.mockResolvedValue(statusWith({ lastClose: { startedAt: '2026-11-16T20:14:00Z', ok: null } }));

    render(<BackupSettings onShowPlans={vi.fn()} />);

    expect(await screen.findByText(/didn't finish: Adurofie was closed before it was done/)).toBeInTheDocument();
  });
});

describe('BackupSettings: a PC that joined the cloud', () => {
  const backup = {
    path: 'C:\\Data\\backups\\adurofie-2026-12-08.db',
    name: 'adurofie-2026-12-08.db',
    kind: 'manual',
    createdAt: '2026-12-08T09:00:00Z',
    sizeBytes: 4096,
  };

  beforeEach(() => {
    getBackupStatus.mockReset();
  });

  it("can't restore a backup, and says why; backups are still made", async () => {
    getBackupStatus.mockResolvedValue({ ...statusWith(), backups: [backup], cloudJoined: true });
    render(<BackupSettings onShowPlans={vi.fn()} />);

    expect(await screen.findByText("Backups can't be restored on this PC")).toBeInTheDocument();
    expect(screen.getByText(/which has newer data than any backup/)).toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: /^Restore$/ })) expect(button).toBeDisabled();
    expect(screen.getByRole('button', { name: /Restore from another file/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Back up now/i })).toBeEnabled();
  });

  it('restores as before on a PC that has not joined', async () => {
    getBackupStatus.mockResolvedValue({ ...statusWith(), backups: [backup], cloudJoined: false });
    render(<BackupSettings onShowPlans={vi.fn()} />);

    expect(await screen.findByRole('button', { name: /Restore from another file/ })).toBeEnabled();
    expect(screen.queryByText("Backups can't be restored on this PC")).not.toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: /^Restore$/ })) expect(button).toBeEnabled();
  });
});
