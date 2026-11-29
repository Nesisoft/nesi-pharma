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
  setBackupPassword: vi.fn(),
  changeBackupPassword: vi.fn(),
  newBackupRecoveryKey: vi.fn(),
}));

import { setBackupPassword, changeBackupPassword } from '@/services/backup';
import { BackupPasswordCard } from '../BackupPasswordCard';

const KEY = 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567';

describe('BackupPasswordCard', () => {
  beforeEach(() => {
    setBackupPassword.mockReset();
    changeBackupPassword.mockReset();
  });

  it('sets the backup password and shows the recovery key once', async () => {
    setBackupPassword.mockResolvedValue({ recovery_key: KEY });
    const onChanged = vi.fn();
    const { container } = render(<BackupPasswordCard encryption={{ passwordSet: false }} onChanged={onChanged} />);

    const [password, confirm] = container.querySelectorAll('input[type="password"]');
    fireEvent.change(password, { target: { value: 'Backup-pass-2026' } });
    fireEvent.change(confirm, { target: { value: 'Backup-pass-2027' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set Backup Password' }));
    expect(await screen.findByText('The two passwords are different')).toBeInTheDocument();
    expect(setBackupPassword).not.toHaveBeenCalled();

    fireEvent.change(confirm, { target: { value: 'Backup-pass-2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set Backup Password' }));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    expect(setBackupPassword).toHaveBeenCalledWith('Backup-pass-2026');
    expect(onChanged).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'I have kept it safe' }));
    expect(screen.queryByText(KEY)).not.toBeInTheDocument();
  });

  it('changes the password with the current one or the recovery key', async () => {
    changeBackupPassword.mockResolvedValue({ changed: true });
    const { container } = render(<BackupPasswordCard encryption={{ passwordSet: true, passwordSetAt: '2026-11-26T08:00:00Z', recoveryKeyAt: '2026-11-26T08:00:00Z' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    const [current, password, confirm] = container.querySelectorAll('input[type="password"]');
    fireEvent.change(current, { target: { value: KEY } });
    fireEvent.change(password, { target: { value: 'New-backup-pass-1' } });
    fireEvent.change(confirm, { target: { value: 'New-backup-pass-1' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Change Password' }).at(-1));
    await waitFor(() => expect(changeBackupPassword).toHaveBeenCalledWith(KEY, 'New-backup-pass-1'));
  });
});
