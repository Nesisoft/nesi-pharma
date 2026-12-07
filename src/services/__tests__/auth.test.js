import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockUser } from '../../test/utils';
import { setCloud } from '../../api/cloud';
import {
  login,
  logout,
  getCurrentUser,
  changePassword,
  completePasswordReset,
  mustChangePassword,
} from '../auth';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    auth: {
      login: vi.fn(),
      logout: vi.fn(),
      me: vi.fn(),
      changePassword: vi.fn(),
    },
    users: {
      resetPassword: vi.fn(),
    },
  },
}));

import { api } from '../../api/client';

describe('Auth Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.getItem.mockReset();
    localStorage.setItem.mockReset();
    localStorage.removeItem.mockReset();
  });

  describe('login', () => {
    it('should login successfully and store token', async () => {
      const mockUser = createMockUser();
      const mockResponse = {
        data: {
          token: 'test-token-123',
          user: mockUser,
          permissions: ['pos.access', 'sales.view'],
          organization: { id: 1, name: 'Test Org' },
          branch: { id: 1, name: 'Main Branch' },
        },
      };

      api.auth.login.mockResolvedValue(mockResponse);

      const result = await login('testuser', 'password123');

      expect(api.auth.login).toHaveBeenCalledWith('testuser', 'password123');
      expect(localStorage.setItem).toHaveBeenCalledWith('auth_token', 'test-token-123');
      // Effective permissions from the API are attached to the user
      expect(result.user).toEqual({ ...mockUser, permissions: ['pos.access', 'sales.view'] });
      expect(result.token).toBe('test-token-123');
      expect(result.passwordResetRequired).toBe(false);
    });

    it('should throw error when username or password is missing', async () => {
      await expect(login('', 'password')).rejects.toThrow(
        'Username and password are required'
      );
      await expect(login('username', '')).rejects.toThrow(
        'Username and password are required'
      );
    });

    it('should propagate API errors', async () => {
      const error = new Error('Invalid credentials');
      api.auth.login.mockRejectedValue(error);

      await expect(login('user', 'wrong-password')).rejects.toThrow('Invalid credentials');
    });

    it('should detect password reset required', async () => {
      const mockUser = createMockUser({ password_reset_required: true });
      api.auth.login.mockResolvedValue({
        data: {
          token: 'token',
          user: mockUser,
          organization: {},
          branch: {},
        },
      });

      const result = await login('user', 'password');

      expect(result.passwordResetRequired).toBe(true);
    });

    it('should detect password reset required from SQLite 1 (older backends)', async () => {
      api.auth.login.mockResolvedValue({
        data: { token: 'token', user: createMockUser({ password_reset_required: 1 }), organization: {}, branch: {} },
      });

      expect((await login('user', 'password')).passwordResetRequired).toBe(true);
    });
  });

  describe('login on the cloud (api/cloud.js)', () => {
    const signedIn = () => ({ data: { token: 'token', user: createMockUser(), permissions: [], organization: {}, branch: {} } });

    afterEach(() => setCloud(false));

    it('keeps the pharmacy code typed, for every request after and the next sign-in', async () => {
      setCloud(true);
      api.auth.login.mockResolvedValue(signedIn());

      await login('admin', 'password123', { pharmacyCode: '  Agnes-Pharmacy ' });

      expect(localStorage.setItem).toHaveBeenCalledWith('pharmacy_code', 'agnes-pharmacy');
      expect(api.auth.login).toHaveBeenCalledWith('admin', 'password123');
      expect(localStorage.setItem).toHaveBeenCalledWith('auth_token', 'token');
    });

    it("refuses a code that can't be one, without asking the server", async () => {
      setCloud(true);

      await expect(login('admin', 'password123', {})).rejects.toThrow('Enter the pharmacy code');
      await expect(login('admin', 'password123', { pharmacyCode: 'ab' })).rejects.toThrow('A pharmacy code has 3 to 30 characters');
      expect(api.auth.login).not.toHaveBeenCalled();
      expect(localStorage.setItem).not.toHaveBeenCalled();
    });

    it('needs no code off the cloud', async () => {
      api.auth.login.mockResolvedValue(signedIn());

      await login('admin', 'password123');

      expect(api.auth.login).toHaveBeenCalledWith('admin', 'password123');
      expect(localStorage.setItem).not.toHaveBeenCalledWith('pharmacy_code', expect.anything());
    });
  });

  describe('mustChangePassword', () => {
    it('is true for true, 1 and "1" only', () => {
      expect([true, 1, '1'].map((flag) => mustChangePassword({ password_reset_required: flag }))).toEqual([true, true, true]);
      expect([false, 0, '0', null, undefined].map((flag) => mustChangePassword({ password_reset_required: flag }))).toEqual([false, false, false, false, false]);
      expect(mustChangePassword(null)).toBe(false);
    });
  });

  describe('logout', () => {
    it('should logout and clear token', async () => {
      localStorage.getItem.mockReturnValue('existing-token');
      api.auth.logout.mockResolvedValue({});

      await logout();

      expect(api.auth.logout).toHaveBeenCalled();
      expect(localStorage.removeItem).toHaveBeenCalledWith('auth_token');
    });

    it('should clear token even if API logout fails', async () => {
      localStorage.getItem.mockReturnValue('existing-token');
      api.auth.logout.mockRejectedValue(new Error('Network error'));

      await logout();

      expect(localStorage.removeItem).toHaveBeenCalledWith('auth_token');
    });

    it('should skip API call if no token exists', async () => {
      localStorage.getItem.mockReturnValue(null);

      await logout();

      expect(api.auth.logout).not.toHaveBeenCalled();
      expect(localStorage.removeItem).toHaveBeenCalledWith('auth_token');
    });
  });

  describe('getCurrentUser', () => {
    it('should return null if no token', async () => {
      localStorage.getItem.mockReturnValue(null);

      const result = await getCurrentUser();

      expect(result).toBeNull();
      expect(api.auth.me).not.toHaveBeenCalled();
    });

    it('should return user data when authenticated', async () => {
      const mockUser = createMockUser();
      localStorage.getItem.mockReturnValue('valid-token');
      api.auth.me.mockResolvedValue({ data: { user: mockUser, permissions: ['dashboard.view'] } });

      const result = await getCurrentUser();

      expect(result).toEqual({ ...mockUser, permissions: ['dashboard.view'] });
    });

    it('should clear token and return null on 401 error', async () => {
      localStorage.getItem.mockReturnValue('expired-token');
      const error = new Error('Unauthorized');
      error.status = 401;
      api.auth.me.mockRejectedValue(error);

      const result = await getCurrentUser();

      expect(result).toBeNull();
      expect(localStorage.removeItem).toHaveBeenCalledWith('auth_token');
    });
  });

  describe('changePassword', () => {
    it('should change password successfully', async () => {
      api.auth.changePassword.mockResolvedValue({});

      const result = await changePassword(1, 'oldpass', 'newpass');

      expect(api.auth.changePassword).toHaveBeenCalledWith('oldpass', 'newpass');
      expect(result.success).toBe(true);
    });

    it('should propagate errors', async () => {
      api.auth.changePassword.mockRejectedValue(new Error('Wrong password'));

      await expect(changePassword(1, 'wrong', 'new')).rejects.toThrow('Wrong password');
    });
  });

  describe('completePasswordReset', () => {
    it('should complete password reset successfully', async () => {
      api.auth.changePassword.mockResolvedValue({});

      const result = await completePasswordReset(1, 'newpassword');

      expect(api.auth.changePassword).toHaveBeenCalledWith(null, 'newpassword');
      expect(result.success).toBe(true);
    });

    it('should reject a password the server would refuse (fewer than 8 characters)', async () => {
      await expect(completePasswordReset(1, 'Short-1')).rejects.toThrow(
        'The password must be at least 8 characters'
      );
      expect(api.auth.changePassword).not.toHaveBeenCalled();
    });
  });
});
