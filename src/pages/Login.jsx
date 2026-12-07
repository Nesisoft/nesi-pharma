import React, { useState } from 'react';
import { Input, Button, Alert } from '@/components/common';
import { Building2, Lock, User } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useNavigate, Link } from 'react-router-dom';
import { useFormValidation } from '@/hooks/useFormValidation';
import { CommonSchemas } from '@/utils/validation';
import { isCloud, getPharmacyCode } from '@/api/cloud';
import { normalizePharmacyCode, pharmacyCodeProblem } from '../../backend/src/constants/pharmacyCodes.js';
import appIcon from '/icon.png';

// On the cloud the pharmacy code comes first (api/cloud.js)
const CLOUD_LOGIN_SCHEMA = {
  pharmacyCode: [(value) => pharmacyCodeProblem(normalizePharmacyCode(value))],
  ...CommonSchemas.login,
};

export const Login = () => {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  // Known before this page shows (the app's first request): fixed for the page
  const [onCloud] = useState(isCloud);
  const { login } = useAuth();
  const navigate = useNavigate();

  // Login form validation
  const loginValidation = useFormValidation(
    {
      // The code this browser signed in with last time
      pharmacyCode: onCloud ? getPharmacyCode() : '',
      username: '',
      password: '',
    },
    onCloud ? CLOUD_LOGIN_SCHEMA : CommonSchemas.login,
    async (formValues) => {
      setError('');
      setLoading(true);

      try {
        await login(formValues.username, formValues.password, onCloud ? { pharmacyCode: formValues.pharmacyCode } : undefined);
        navigate('/');
      } catch (err) {
        setError(err.message || 'Login failed. Please check your credentials.');
      } finally {
        setLoading(false);
      }
    }
  );

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-8">
          {/* Logo */}
          <div className="flex justify-center mb-8">
            <div className="w-16 h-16 bg-blue-600 rounded-xl flex items-center justify-center overflow-hidden">
              <img src={appIcon} alt="Adurofie PMS" className="w-12 h-12 object-contain" />
            </div>
          </div>

          {/* Title */}
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold text-slate-900 dark:text-white">Adurofie PMS</h1>
            <p className="text-slate-600 dark:text-slate-300 mt-2">Pharmacy Management System</p>
          </div>

          {/* Error Alert */}
          {error && (
            <div className="mb-6">
              <Alert type="error" message={error} />
            </div>
          )}

          {/* Login Form */}
          <form onSubmit={loginValidation.handleSubmit} className="space-y-4">
            {onCloud && (
              <Input
                label="Pharmacy code"
                type="text"
                placeholder="e.g. agnes-pharmacy"
                icon={Building2}
                autoComplete="organization"
                helperText="Your pharmacy's code on the Adurofie cloud. Ask your administrator if you don't know it."
                {...loginValidation.getFieldProps('pharmacyCode')}
                required
              />
            )}

            <Input
              label="Username"
              type="text"
              placeholder="Enter your username"
              icon={User}
              {...loginValidation.getFieldProps('username')}
              required
            />

            <Input
              label="Password"
              type="password"
              placeholder="Enter your password"
              icon={Lock}
              {...loginValidation.getFieldProps('password')}
              required
            />

            <div className="flex items-center justify-between">
              <label className="flex items-center">
                <input
                  type="checkbox"
                  className="w-4 h-4 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
                />
                <span className="ml-2 text-sm text-slate-600 dark:text-slate-300">Remember me</span>
              </label>
              <button
                type="button"
                className="text-sm text-blue-600 hover:text-blue-700 font-medium"
                onClick={() => setShowForgotHelp((shown) => !shown)}
              >
                Forgot password?
              </button>
            </div>

            {showForgotHelp && (
              <Alert
                type="info"
                message="Ask an administrator to reset your password on the Users page. They will give you a temporary password, and you choose your own when you sign in with it."
              />
            )}

            <Button
              type="submit"
              variant="primary"
              fullWidth
              disabled={loading || loginValidation.isSubmitting}
            >
              {loading || loginValidation.isSubmitting ? 'Signing in...' : 'Sign In'}
            </Button>
          </form>

      {/* Help Text */}
      {/* <div className="mt-6 text-center text-sm text-slate-600 dark:text-slate-300">
        <p>Default credentials:</p>
        <p className="font-mono mt-1">Username: <strong>admin</strong> | Password: <strong>admin123</strong></p>
      </div> */}
    </div>

    {/* Footer */}
    <div className="text-center mt-6 text-sm text-slate-600 dark:text-slate-300">
      <p>© 2024 Adurofie PMS. All rights reserved.</p>
      <div className="mt-2 space-x-4">
        <Link to="/terms-of-service" className="text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300">
          Terms of Service
        </Link>
        <span className="text-slate-400">•</span>
        <Link to="/privacy-policy" className="text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300">
          Privacy Policy
        </Link>
      </div>
    </div>
  </div>
</div>);
};