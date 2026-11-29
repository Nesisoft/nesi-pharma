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

vi.mock('@/services/backup', async (importOriginal) => ({
  ...(await importOriginal()),
  inspectBackup: vi.fn(),
  restoreBackup: vi.fn(),
  inspectSetupBackup: vi.fn(),
  restoreSetupBackup: vi.fn(),
}));

import { inspectBackup, restoreBackup, inspectSetupBackup, restoreSetupBackup } from '@/services/backup';
import { RestoreBackupDialog } from '../RestoreBackupDialog';

const FILE = 'E:\\b.db';

const preview = {
  file: { name: 'adurofie-20261104-160200-auto-1a2b3c.db', path: FILE, sizeBytes: 2048, createdAt: '2026-11-04T16:02:00Z', kind: 'auto' },
  organization: { id: 'org', name: 'Kumasi Central Pharmacy' },
  counts: { users: 2, products: 120, customers: 30, sales: 900 },
  admins: [{ username: 'ama', fullName: 'Ama Mensah' }],
  lastSaleAt: '2026-11-04T15:58:00Z',
  dataAsOf: '2026-11-04T15:58:00Z',
  plan: { backupsIncluded: true },
  schema: 'same',
  you: null,
};

const passwordInput = (container) => container.querySelector('input[type="password"]');

describe('RestoreBackupDialog', () => {
  beforeEach(() => {
    for (const fn of [inspectBackup, restoreBackup, inspectSetupBackup, restoreSetupBackup]) fn.mockReset();
  });

  it('first run: shows who can sign in, needs an administrator sign-in from the backup, then explains what to do', async () => {
    inspectSetupBackup.mockResolvedValue(preview);
    restoreSetupBackup.mockResolvedValue({ restored: preview });
    const onRestored = vi.fn();

    const { container } = render(
      <RestoreBackupDialog isOpen mode="setup" initialPath={FILE} onClose={vi.fn()} onRestored={onRestored} />
    );

    expect(await screen.findByText('Kumasi Central Pharmacy')).toBeInTheDocument();
    expect(screen.getByText('ama (Ama Mensah)')).toBeInTheDocument();
    const restore = screen.getByRole('button', { name: /restore this backup/i });
    expect(restore).toBeDisabled();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ama' } });
    fireEvent.change(passwordInput(container), { target: { value: 'secret' } });
    fireEvent.click(restore);

    await waitFor(() => expect(restoreSetupBackup).toHaveBeenCalledWith(FILE, 'ama', 'secret', null));
    expect(await screen.findByText(/data is back on this PC/i)).toBeInTheDocument();
    expect(onRestored).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /continue to sign in/i }));
    expect(onRestored).toHaveBeenCalled();
  });

  it('Settings: warns what will be removed and asks for the password', async () => {
    inspectBackup.mockResolvedValue({
      ...preview,
      sameOrganization: true,
      you: { inBackup: false, isActiveAdmin: false, samePassword: false },
      current: { organizationName: 'Kumasi Central Pharmacy', salesAfterBackup: 37, newestSaleAfterBackup: '2026-11-05T17:46:00Z', openCashSessions: 1 },
    });
    restoreBackup.mockRejectedValue(Object.assign(new Error("That password isn't correct."), { code: 'INVALID_PASSWORD' }));

    const { container } = render(
      <RestoreBackupDialog isOpen mode="settings" initialPath={FILE} onClose={vi.fn()} onRestored={vi.fn()} />
    );

    expect(await screen.findByText(/37 sales made after this backup/)).toBeInTheDocument();
    expect(screen.getByText(/Open cash sessions will be removed/)).toBeInTheDocument();
    expect(screen.getByText(/numbers given out after this backup was made will be given out again/)).toBeInTheDocument();
    expect(screen.getByText(/Your account isn't in this backup/)).toBeInTheDocument();

    fireEvent.change(passwordInput(container), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: /replace all data/i }));

    expect(await screen.findByText("That password isn't correct.")).toBeInTheDocument();
    expect(restoreBackup).toHaveBeenCalledWith(FILE, 'wrong', null);
  });

  it('asks for the backup password of an encrypted copy from another PC, and restores with it', async () => {
    const encrypted = { ...preview, file: { ...preview.file, name: preview.file.name + '.enc', encrypted: true }, sameOrganization: true, you: null, current: { organizationName: 'Kumasi Central Pharmacy', salesAfterBackup: 0, openCashSessions: 0 } };
    inspectBackup
      .mockRejectedValueOnce(Object.assign(new Error('This backup is encrypted.'), { code: 'BACKUP_PASSWORD_NEEDED' }))
      .mockRejectedValueOnce(Object.assign(new Error("That isn't the backup password or the recovery key for this backup."), { code: 'BACKUP_PASSWORD_WRONG' }))
      .mockResolvedValueOnce(encrypted);
    restoreBackup.mockResolvedValue({ restored: encrypted });

    const { container } = render(<RestoreBackupDialog isOpen mode="settings" initialPath={FILE} onClose={vi.fn()} onRestored={vi.fn()} />);

    expect(await screen.findByTestId('unlock-backup')).toBeInTheDocument();
    fireEvent.change(passwordInput(container), { target: { value: 'wrong one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open Backup' }));
    expect(await screen.findByText("That isn't the backup password or the recovery key for this backup.")).toBeInTheDocument();
    expect(inspectBackup).toHaveBeenLastCalledWith(FILE, 'wrong one');

    fireEvent.change(passwordInput(container), { target: { value: 'Backup-pass-2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open Backup' }));
    expect(await screen.findByText('Kumasi Central Pharmacy')).toBeInTheDocument();

    fireEvent.change(passwordInput(container), { target: { value: 'my sign-in password' } });
    fireEvent.click(screen.getByRole('button', { name: /replace all data/i }));
    await waitFor(() => expect(restoreBackup).toHaveBeenCalledWith(FILE, 'my sign-in password', 'Backup-pass-2026'));
  });

  it('shows why a file was refused, and lets the user choose another', async () => {
    inspectBackup.mockRejectedValue(Object.assign(new Error('This is an old-style backup (.json)…'), { code: 'LEGACY_JSON_BACKUP' }));

    render(<RestoreBackupDialog isOpen mode="settings" initialPath="E:\\old.json" onClose={vi.fn()} onRestored={vi.fn()} />);

    expect(await screen.findByText('This is an old-style backup (.json)…')).toBeInTheDocument();
    expect(screen.getByText('Backup file (full path)')).toBeInTheDocument();
  });
});
