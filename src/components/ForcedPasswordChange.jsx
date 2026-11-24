import React, { useState } from 'react';
import { Modal, Input, Button } from '@/components/common';
import { Lock, AlertCircle, CheckCircle2 } from 'lucide-react';
import { completePasswordReset } from '@/services/auth';
import { useAuth } from '@/hooks/useAuth';
import toast from 'react-hot-toast';

export const ForcedPasswordChangeModal = ({ isOpen, userId, onComplete }) => {
  const { logout } = useAuth();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  const validatePassword = () => {
    setError('');

    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters long');
      return false;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return false;
    }

    // Password strength validation
    const hasUpperCase = /[A-Z]/.test(newPassword);
    const hasLowerCase = /[a-z]/.test(newPassword);
    const hasNumber = /[0-9]/.test(newPassword);

    if (!hasUpperCase || !hasLowerCase || !hasNumber) {
      setError('Password must contain uppercase, lowercase, and numbers');
      return false;
    }

    return true;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!validatePassword()) {
      return;
    }

    setIsSubmitting(true);
    try {
      await completePasswordReset(userId, newPassword);
      toast.success('Password changed successfully!');
      onComplete();
    } catch (error) {
      console.error('Error changing password:', error);
      setError(error.message || 'Failed to change password');
      toast.error(error.message || 'Failed to change password');
    } finally {
      setIsSubmitting(false);
    }
  };

  const getPasswordStrength = () => {
    if (!newPassword) return { strength: 0, label: '', color: '' };

    let strength = 0;
    if (newPassword.length >= 6) strength++;
    if (newPassword.length >= 8) strength++;
    if (/[A-Z]/.test(newPassword)) strength++;
    if (/[a-z]/.test(newPassword)) strength++;
    if (/[0-9]/.test(newPassword)) strength++;
    if (/[^A-Za-z0-9]/.test(newPassword)) strength++;

    if (strength <= 2) return { strength, label: 'Weak', color: 'bg-red-500' };
    if (strength <= 4) return { strength, label: 'Medium', color: 'bg-yellow-500' };
    return { strength, label: 'Strong', color: 'bg-green-500' };
  };

  const passwordStrength = getPasswordStrength();

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {}} // Prevent closing - user must change password
      title="Choose Your Password"
      size="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Warning Banner */}
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-medium text-amber-900 dark:text-amber-100">
                Your administrator set the password you signed in with
              </p>
              <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
                Choose your own password before you continue. Nobody else should know it.
              </p>
            </div>
          </div>
        </div>

        {/* New Password */}
        <Input
          label="New Password"
          type="password"
          placeholder="Enter new password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          icon={Lock}
          required
          autoFocus
        />

        {/* Password Strength Indicator */}
        {newPassword && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-sm">
              <span className="text-slate-600 dark:text-slate-300">Password strength:</span>
              <span className={`font-medium ${
                passwordStrength.label === 'Weak' ? 'text-red-600' :
                passwordStrength.label === 'Medium' ? 'text-yellow-600' :
                'text-green-600'
              }`}>
                {passwordStrength.label}
              </span>
            </div>
            <div className="h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${passwordStrength.color}`}
                style={{ width: `${(passwordStrength.strength / 6) * 100}%` }}
              />
            </div>
          </div>
        )}

        {/* Confirm Password */}
        <Input
          label="Confirm New Password"
          type="password"
          placeholder="Re-enter new password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          icon={Lock}
          required
        />

        {/* Password Requirements */}
        <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-2">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
            Password requirements:
          </p>
          <div className="space-y-1">
            <PasswordRequirement
              met={newPassword.length >= 6}
              text="At least 6 characters"
            />
            <PasswordRequirement
              met={/[A-Z]/.test(newPassword)}
              text="Contains uppercase letter"
            />
            <PasswordRequirement
              met={/[a-z]/.test(newPassword)}
              text="Contains lowercase letter"
            />
            <PasswordRequirement
              met={/[0-9]/.test(newPassword)}
              text="Contains number"
            />
            <PasswordRequirement
              met={newPassword === confirmPassword && newPassword.length > 0}
              text="Passwords match"
            />
          </div>
        </div>

        {/* Error Message */}
        {error && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3">
            <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          </div>
        )}

        {/* Submit Button */}
        <Button
          type="submit"
          variant="primary"
          fullWidth
          disabled={isSubmitting || !newPassword || !confirmPassword}
        >
          {isSubmitting ? 'Changing Password...' : 'Change Password'}
        </Button>

        <p className="text-xs text-center text-slate-500 dark:text-slate-400">
          You cannot skip this step.{' '}
          <button
            type="button"
            className="underline hover:text-slate-700 dark:hover:text-slate-200"
            onClick={() => logout()}
          >
            Sign out
          </button>
        </p>
      </form>
    </Modal>
  );
};

const PasswordRequirement = ({ met, text }) => (
  <div className="flex items-center gap-2 text-sm">
    <div className={`w-4 h-4 rounded-full flex items-center justify-center ${
      met ? 'bg-green-100 dark:bg-green-900/30' : 'bg-slate-200 dark:bg-slate-700'
    }`}>
      {met && <CheckCircle2 className="w-3 h-3 text-green-600 dark:text-green-400" />}
    </div>
    <span className={met ? 'text-slate-700 dark:text-slate-300' : 'text-slate-500 dark:text-slate-400'}>
      {text}
    </span>
  </div>
);
