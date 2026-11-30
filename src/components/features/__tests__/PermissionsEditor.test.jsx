import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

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

import { PermissionsEditor } from '../PermissionsEditor';
import { PERMISSION_GROUPS, PERMISSION_LABELS, ROLE_DEFAULT_PERMISSIONS } from '@/services/permissions';

// A permission a cashier doesn't have by default, and its group
const defaults = ROLE_DEFAULT_PERMISSIONS.cashier;
const [groupName, permissions] = Object.entries(PERMISSION_GROUPS).find(([, list]) => list.some((p) => !defaults.includes(p)));
const extra = permissions.find((p) => !defaults.includes(p));
const extraLabel = PERMISSION_LABELS[extra]?.label || PERMISSION_LABELS[extra] || extra;

describe('The permissions editor', () => {
  it('opens a group whose permissions differ from the role\'s, and lets it be closed', () => {
    const { rerender } = render(<PermissionsEditor role="cashier" selectedPermissions={defaults} onChange={() => {}} />);
    // Nothing changed: the groups start closed
    expect(screen.queryByText(extraLabel)).toBeNull();

    rerender(<PermissionsEditor role="cashier" selectedPermissions={[...defaults, extra]} onChange={() => {}} />);
    expect(screen.getByText(extraLabel)).toBeTruthy();

    // Closed by hand, it stays closed; opened again, it shows the permissions
    fireEvent.click(screen.getByText(groupName));
    expect(screen.queryByText(extraLabel)).toBeNull();
    fireEvent.click(screen.getByText(groupName));
    expect(screen.getByText(extraLabel)).toBeTruthy();
  });

  it('keeps groups closed when it isn\'t showing changes', () => {
    render(<PermissionsEditor role="cashier" selectedPermissions={[...defaults, extra]} showDiff={false} onChange={() => {}} />);
    expect(screen.queryByText(extraLabel)).toBeNull();
  });
});
