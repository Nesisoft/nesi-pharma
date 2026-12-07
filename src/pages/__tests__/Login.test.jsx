/**
 * The sign-in page: the username and password, and on the cloud the pharmacy
 * code first (api/cloud.js), filled with the one this browser used last.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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

vi.mock('/icon.png', () => ({ default: 'icon.png' }));
const auth = vi.hoisted(() => ({ login: null }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ login: auth.login }) }));
const place = vi.hoisted(() => ({ cloud: false, code: '' }));
vi.mock('@/api/cloud', () => ({ isCloud: () => place.cloud, getPharmacyCode: () => place.code }));

import { Login } from '../Login';

function renderLogin() {
  return render(
    <MemoryRouter>
      <Login />
    </MemoryRouter>
  );
}

function signIn({ username = 'admin', password = 'Secret-pass-1' } = {}) {
  fireEvent.change(screen.getByPlaceholderText('Enter your username'), { target: { name: 'username', value: username } });
  fireEvent.change(screen.getByPlaceholderText('Enter your password'), { target: { name: 'password', value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
}

describe('Login', () => {
  beforeEach(() => {
    auth.login = vi.fn(async () => ({}));
    place.cloud = false;
    place.code = '';
  });

  it('asks for the username and password only, in the desktop app', async () => {
    renderLogin();
    expect(screen.queryByText('Pharmacy code')).not.toBeInTheDocument();

    signIn();

    await waitFor(() => expect(auth.login).toHaveBeenCalledWith('admin', 'Secret-pass-1', undefined));
  });

  it('asks for the pharmacy code first on the cloud, filled with the one used last', async () => {
    place.cloud = true;
    place.code = 'agnes-pharmacy';
    renderLogin();

    expect(screen.getByText('Pharmacy code')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('e.g. agnes-pharmacy')).toHaveValue('agnes-pharmacy');

    signIn();

    await waitFor(() => expect(auth.login).toHaveBeenCalledWith('admin', 'Secret-pass-1', { pharmacyCode: 'agnes-pharmacy' }));
  });

  it("says what is wrong with a code that can't be one, and doesn't sign in", async () => {
    place.cloud = true;
    renderLogin();

    fireEvent.change(screen.getByPlaceholderText('e.g. agnes-pharmacy'), { target: { name: 'pharmacyCode', value: 'ab' } });
    signIn();

    expect(await screen.findByText('A pharmacy code has 3 to 30 characters')).toBeInTheDocument();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it("shows the server's answer for a code no pharmacy has", async () => {
    place.cloud = true;
    auth.login = vi.fn(async () => {
      throw Object.assign(new Error('No pharmacy has that code. Check the pharmacy code.'), { code: 'PHARMACY_NOT_FOUND' });
    });
    renderLogin();

    fireEvent.change(screen.getByPlaceholderText('e.g. agnes-pharmacy'), { target: { name: 'pharmacyCode', value: 'agnes-pharmacy' } });
    signIn();

    expect(await screen.findByText('No pharmacy has that code. Check the pharmacy code.')).toBeInTheDocument();
  });
});
