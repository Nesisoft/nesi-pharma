import React, { useEffect, useState } from 'react';
import { Input, Button, Alert } from '@/components/common';
import appIcon from '/icon.png';
import {
  Building,
  User,
  Lock,
  Mail,
  Phone,
  MapPin,
  Settings,
  ChevronRight,
  ChevronLeft,
  Check,
  Loader2,
  Shield,
  Store,
  ArchiveRestore,
  Network,
  Cloud
} from 'lucide-react';
import MainPcPairForm from '@/components/network/MainPcPairForm';
import CloudJoinForm from '@/components/setup/CloudJoinForm';
import { canConnectToMainPc } from '@/services/mainPc';
import { initializeSystem, validateSetupData, getCloudJoin } from '@/services/setup';
import { passwordProblem } from '@/utils/validation';
import RestoreBackupDialog from '@/components/backup/RestoreBackupDialog';
import toast from 'react-hot-toast';

const STEPS = [
  { id: 'organization', title: 'Organization', icon: Building },
  { id: 'branch', title: 'Main Branch', icon: Store },
  { id: 'admin', title: 'Admin Account', icon: Shield },
  { id: 'settings', title: 'Settings', icon: Settings },
  { id: 'review', title: 'Review', icon: Check }
];

export const Setup = ({ onSetupComplete }) => {
  // null: choose; 'new': the setup steps; 'restore': restore a backup
  // instead; 'connect': use the main PC's data; 'cloud': a branch's PC
  // joining its pharmacy on the cloud
  const [mode, setMode] = useState(null);
  // { available, pending } (services/setup.js getCloudJoin), null until known
  const [cloudJoin, setCloudJoin] = useState(null);
  const [currentStep, setCurrentStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});

  // Form data
  const [formData, setFormData] = useState({
    organization: {
      name: '',
      address: '',
      phone: '',
      email: ''
    },
    branch: {
      name: 'Main Branch',
      address: '',
      phone: '',
      email: ''
    },
    admin: {
      username: '',
      password: '',
      confirmPassword: '',
      full_name: '',
      email: '',
      phone: ''
    },
    settings: {
      currency: 'GHS',
      tax_rate: '0',
      low_stock_threshold: '10',
      expiry_alert_days: '90',
      require_cash_session: false
    }
  });

  const updateFormData = (section, field, value) => {
    setFormData(prev => ({
      ...prev,
      [section]: {
        ...prev[section],
        [field]: value
      }
    }));
    // Clear error for this field
    if (errors[`${section}${field.charAt(0).toUpperCase() + field.slice(1)}`]) {
      setErrors(prev => {
        const newErrors = { ...prev };
        delete newErrors[`${section}${field.charAt(0).toUpperCase() + field.slice(1)}`];
        return newErrors;
      });
    }
  };

  const validateCurrentStep = () => {
    const stepErrors = {};

    switch (STEPS[currentStep].id) {
      case 'organization':
        if (!formData.organization.name?.trim()) {
          stepErrors.organizationName = 'Organization name is required';
        }
        break;

      case 'branch':
        if (!formData.branch.name?.trim()) {
          stepErrors.branchName = 'Branch name is required';
        }
        break;

      case 'admin':
        if (!formData.admin.username?.trim()) {
          stepErrors.adminUsername = 'Username is required';
        } else if (formData.admin.username.length < 3) {
          stepErrors.adminUsername = 'Username must be at least 3 characters';
        } else if (!/^[a-zA-Z0-9_]+$/.test(formData.admin.username)) {
          stepErrors.adminUsername = 'Username can only contain letters, numbers, and underscores';
        }

        if (!formData.admin.password) {
          stepErrors.adminPassword = 'Password is required';
        } else {
          // The server's password rule (backend/src/constants/passwordRules.js)
          const problem = passwordProblem(formData.admin.password, { username: formData.admin.username });
          if (problem) stepErrors.adminPassword = problem;
        }

        if (formData.admin.password !== formData.admin.confirmPassword) {
          stepErrors.adminConfirmPassword = 'Passwords do not match';
        }

        if (!formData.admin.full_name?.trim()) {
          stepErrors.adminFullName = 'Full name is required';
        }

        if (formData.admin.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.admin.email)) {
          stepErrors.adminEmail = 'Invalid email format';
        }
        break;
    }

    setErrors(stepErrors);
    return Object.keys(stepErrors).length === 0;
  };

  const nextStep = () => {
    if (validateCurrentStep()) {
      setCurrentStep(prev => Math.min(prev + 1, STEPS.length - 1));
    }
  };

  const prevStep = () => {
    if (currentStep === 0) {
      setMode(null);
      return;
    }
    setCurrentStep(prev => Math.max(prev - 1, 0));
  };

  // Joining from the cloud is offered once the cloud's address is set; a join
  // waiting for its data opens it at once
  useEffect(() => {
    let current = true;
    getCloudJoin()
      .then((state) => {
        if (!current || !state) return;
        setCloudJoin(state);
        if (state.pending) setMode('cloud');
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);

  const handleJoined = () => {
    toast.success("Joined. Sign in with your usual user name and password; an administrator then activates the pharmacy's licence in Settings > License.", {
      duration: 10000,
    });
    onSetupComplete?.();
  };

  const handleRestored = () => {
    toast.success('Backup restored. Sign in with your usual user name and password.', { duration: 8000 });
    onSetupComplete?.();
  };

  const renderModeChoice = () => (
    <div className="space-y-4">
      <div className="text-center mb-2">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">How do you want to start?</h2>
      </div>
      <button
        type="button"
        onClick={() => setMode('new')}
        className="w-full flex items-start gap-4 p-5 text-left border-2 border-slate-200 dark:border-slate-700 rounded-xl hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-slate-700 transition-colors"
      >
        <div className="w-12 h-12 rounded-lg bg-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
          <Store className="w-6 h-6" />
        </div>
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">Set up a new pharmacy</p>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            First time using Adurofie PMS. Enter your pharmacy's details and create the administrator account.
          </p>
        </div>
      </button>
      <button
        type="button"
        onClick={() => setMode('restore')}
        className="w-full flex items-start gap-4 p-5 text-left border-2 border-slate-200 dark:border-slate-700 rounded-xl hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-slate-700 transition-colors"
      >
        <div className="w-12 h-12 rounded-lg bg-teal-100 text-teal-600 flex items-center justify-center flex-shrink-0">
          <ArchiveRestore className="w-6 h-6" />
        </div>
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">Restore from a backup</p>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            Used Adurofie on another PC before? Restore a backup (a .db file, for example on a USB drive or in OneDrive) to
            bring across your data, users and plan, then sign in with your usual account.
          </p>
        </div>
      </button>
      {cloudJoin?.available && (
        <button
          type="button"
          onClick={() => setMode('cloud')}
          className="w-full flex items-start gap-4 p-5 text-left border-2 border-slate-200 dark:border-slate-700 rounded-xl hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-slate-700 transition-colors"
        >
          <div className="w-12 h-12 rounded-lg bg-sky-100 text-sky-600 flex items-center justify-center flex-shrink-0">
            <Cloud className="w-6 h-6" />
          </div>
          <div>
            <p className="font-semibold text-slate-900 dark:text-white">Join your pharmacy&apos;s cloud</p>
            <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
              A new branch&apos;s PC for a pharmacy that already uses the Adurofie cloud. Join with the pharmacy code and a PC code
              from the cloud&apos;s Settings &gt; Branches, and start from the pharmacy&apos;s data.
            </p>
          </div>
        </button>
      )}
      {canConnectToMainPc() && (
        <button
          type="button"
          onClick={() => setMode('connect')}
          className="w-full flex items-start gap-4 p-5 text-left border-2 border-slate-200 dark:border-slate-700 rounded-xl hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-slate-700 transition-colors"
        >
          <div className="w-12 h-12 rounded-lg bg-indigo-100 text-indigo-600 flex items-center justify-center flex-shrink-0">
            <Network className="w-6 h-6" />
          </div>
          <div>
            <p className="font-semibold text-slate-900 dark:text-white">Connect to the main PC</p>
            <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
              Another PC in this pharmacy already has Adurofie and shares it on the shop network (Multi-PC, LAN). Pair this PC with it
              using a code from its Settings, and work on the same data.
            </p>
          </div>
        </button>
      )}
    </div>
  );

  // Another PC on the shop network: pair with the main PC (LAN part 3)
  const renderConnect = () => (
    <div className="space-y-4">
      <div className="text-center mb-2">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Connect to the main PC</h2>
      </div>
      <MainPcPairForm onCancel={() => setMode(null)} />
    </div>
  );

  // A new branch's PC: join the pharmacy on the cloud (cloud phase 3 step 5)
  const renderCloudJoin = () => (
    <div className="space-y-4">
      <div className="text-center mb-2">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Join your pharmacy&apos;s cloud</h2>
      </div>
      <CloudJoinForm
        pending={cloudJoin?.pending || null}
        onCancel={() => setMode(null)}
        onJoined={handleJoined}
        onStateChange={setCloudJoin}
      />
    </div>
  );

  const handleSubmit = async () => {
    setError('');
    setLoading(true);

    try {
      // Prepare data for API (remove confirmPassword)
      const setupData = {
        organization: formData.organization,
        branch: formData.branch,
        admin: {
          username: formData.admin.username,
          password: formData.admin.password,
          full_name: formData.admin.full_name,
          email: formData.admin.email || undefined,
          phone: formData.admin.phone || undefined
        },
        settings: formData.settings
      };

      // Validate all data
      const validation = validateSetupData(setupData);
      if (!validation.isValid) {
        setErrors(validation.errors);
        setError('Please fix the errors before submitting');
        // Go back to the first step with errors
        const errorKeys = Object.keys(validation.errors);
        if (errorKeys.some(k => k.startsWith('organization'))) setCurrentStep(0);
        else if (errorKeys.some(k => k.startsWith('branch'))) setCurrentStep(1);
        else if (errorKeys.some(k => k.startsWith('admin'))) setCurrentStep(2);
        setLoading(false);
        return;
      }

      await initializeSystem(setupData);
      toast.success('System initialized successfully! You can now log in.');
      onSetupComplete?.();
    } catch (err) {
      setError(err.message || 'Setup failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const renderStepIndicator = () => (
    <div className="flex items-center justify-center mb-8">
      {STEPS.map((step, index) => {
        const Icon = step.icon;
        const isActive = index === currentStep;
        const isCompleted = index < currentStep;

        return (
          <React.Fragment key={step.id}>
            <div
              className={`
                flex items-center justify-center w-10 h-10 rounded-full transition-all
                ${isActive ? 'bg-blue-600 text-white' : ''}
                ${isCompleted ? 'bg-green-500 text-white' : ''}
                ${!isActive && !isCompleted ? 'bg-slate-200 text-slate-500' : ''}
              `}
            >
              {isCompleted ? <Check className="w-5 h-5" /> : <Icon className="w-5 h-5" />}
            </div>
            {index < STEPS.length - 1 && (
              <div
                className={`w-12 h-1 mx-2 rounded ${
                  index < currentStep ? 'bg-green-500' : 'bg-slate-200'
                }`}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );

  const renderOrganizationStep = () => (
    <div className="space-y-4">
      <div className="text-center mb-6">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Organization Details</h2>
        <p className="text-slate-600 dark:text-slate-400 mt-1">Enter your pharmacy or organization information</p>
      </div>

      <Input
        label="Organization Name"
        placeholder="e.g., ABC Pharmacy"
        icon={Building}
        value={formData.organization.name}
        onChange={(e) => updateFormData('organization', 'name', e.target.value)}
        error={errors.organizationName}
        required
      />

      <Input
        label="Address"
        placeholder="Street address"
        icon={MapPin}
        value={formData.organization.address}
        onChange={(e) => updateFormData('organization', 'address', e.target.value)}
      />

      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Phone"
          placeholder="+233 XX XXX XXXX"
          icon={Phone}
          value={formData.organization.phone}
          onChange={(e) => updateFormData('organization', 'phone', e.target.value)}
        />
        <Input
          label="Email"
          type="email"
          placeholder="info@pharmacy.com"
          icon={Mail}
          value={formData.organization.email}
          onChange={(e) => updateFormData('organization', 'email', e.target.value)}
        />
      </div>

    </div>
  );

  const renderBranchStep = () => (
    <div className="space-y-4">
      <div className="text-center mb-6">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Main Branch</h2>
        <p className="text-slate-600 dark:text-slate-400 mt-1">Configure your primary location</p>
      </div>

      <Input
        label="Branch Name"
        placeholder="e.g., Main Branch"
        icon={Store}
        value={formData.branch.name}
        onChange={(e) => updateFormData('branch', 'name', e.target.value)}
        error={errors.branchName}
        required
      />

      <Input
        label="Branch Address"
        placeholder="Leave blank to use organization address"
        icon={MapPin}
        value={formData.branch.address}
        onChange={(e) => updateFormData('branch', 'address', e.target.value)}
      />

      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Phone"
          placeholder="Branch phone"
          icon={Phone}
          value={formData.branch.phone}
          onChange={(e) => updateFormData('branch', 'phone', e.target.value)}
        />
        <Input
          label="Email"
          type="email"
          placeholder="Branch email"
          icon={Mail}
          value={formData.branch.email}
          onChange={(e) => updateFormData('branch', 'email', e.target.value)}
        />
      </div>
    </div>
  );

  const renderAdminStep = () => (
    <div className="space-y-4">
      <div className="text-center mb-6">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Administrator Account</h2>
        <p className="text-slate-600 dark:text-slate-400 mt-1">Create your admin login credentials</p>
      </div>

      <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4 mb-4">
        <p className="text-sm text-amber-800 dark:text-amber-200">
          <strong>Important:</strong> This admin account cannot be deleted. Keep your credentials safe.
        </p>
      </div>

      <Input
        label="Username"
        placeholder="Choose a username"
        icon={User}
        value={formData.admin.username}
        onChange={(e) => updateFormData('admin', 'username', e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
        error={errors.adminUsername}
        required
      />

      <Input
        label="Full Name"
        placeholder="Your full name"
        icon={User}
        value={formData.admin.full_name}
        onChange={(e) => updateFormData('admin', 'full_name', e.target.value)}
        error={errors.adminFullName}
        required
      />

      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Password"
          type="password"
          placeholder="Min. 8 characters"
          icon={Lock}
          value={formData.admin.password}
          onChange={(e) => updateFormData('admin', 'password', e.target.value)}
          error={errors.adminPassword}
          required
        />
        <Input
          label="Confirm Password"
          type="password"
          placeholder="Repeat password"
          icon={Lock}
          value={formData.admin.confirmPassword}
          onChange={(e) => updateFormData('admin', 'confirmPassword', e.target.value)}
          error={errors.adminConfirmPassword}
          required
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Email (optional)"
          type="email"
          placeholder="admin@pharmacy.com"
          icon={Mail}
          value={formData.admin.email}
          onChange={(e) => updateFormData('admin', 'email', e.target.value)}
          error={errors.adminEmail}
        />
        <Input
          label="Phone (optional)"
          placeholder="Phone number"
          icon={Phone}
          value={formData.admin.phone}
          onChange={(e) => updateFormData('admin', 'phone', e.target.value)}
        />
      </div>
    </div>
  );

  const renderSettingsStep = () => (
    <div className="space-y-4">
      <div className="text-center mb-6">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">System Settings</h2>
        <p className="text-slate-600 dark:text-slate-400 mt-1">Configure default settings (can be changed later)</p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Currency
          </label>
          <select
            className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent dark:bg-slate-700 dark:border-slate-600 dark:text-white"
            value={formData.settings.currency}
            onChange={(e) => updateFormData('settings', 'currency', e.target.value)}
          >
            <option value="GHS">GHS - Ghana Cedi</option>
            <option value="USD">USD - US Dollar</option>
            <option value="EUR">EUR - Euro</option>
            <option value="GBP">GBP - British Pound</option>
            <option value="NGN">NGN - Nigerian Naira</option>
          </select>
        </div>
        <Input
          label="Tax Rate (%)"
          type="number"
          placeholder="0"
          value={formData.settings.tax_rate}
          onChange={(e) => updateFormData('settings', 'tax_rate', e.target.value)}
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Default Reorder Level"
          type="number"
          min="0"
          placeholder="10"
          helperText="New products start with this reorder level"
          value={formData.settings.low_stock_threshold}
          onChange={(e) => updateFormData('settings', 'low_stock_threshold', e.target.value)}
        />
        <Input
          label="Expiring Soon (days)"
          type="number"
          min="1"
          max="365"
          placeholder="90"
          helperText="Batches expiring within this many days show as expiring soon"
          value={formData.settings.expiry_alert_days}
          onChange={(e) => updateFormData('settings', 'expiry_alert_days', e.target.value)}
        />
      </div>

      <div className="flex items-center mt-4">
        <input
          type="checkbox"
          id="require_cash_session"
          className="w-4 h-4 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
          checked={formData.settings.require_cash_session}
          onChange={(e) => updateFormData('settings', 'require_cash_session', e.target.checked)}
        />
        <label htmlFor="require_cash_session" className="ml-2 text-sm text-slate-700 dark:text-slate-300">
          Require cash session for POS operations
        </label>
      </div>
    </div>
  );

  const renderReviewStep = () => (
    <div className="space-y-4">
      <div className="text-center mb-6">
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Review & Confirm</h2>
        <p className="text-slate-600 dark:text-slate-400 mt-1">Review your setup before completing</p>
      </div>

      <Alert
        type="info"
        message={'Moving from another PC? Go back and choose "Restore from a backup" instead. After setup, restoring a backup needs your licence key.'}
      />

      {/* Organization Summary */}
      <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
        <h3 className="font-medium text-slate-900 dark:text-white flex items-center mb-2">
          <Building className="w-4 h-4 mr-2" /> Organization
        </h3>
        <div className="text-sm text-slate-600 dark:text-slate-400 space-y-1">
          <p><strong>Name:</strong> {formData.organization.name}</p>
          {formData.organization.address && <p><strong>Address:</strong> {formData.organization.address}</p>}
          {formData.organization.phone && <p><strong>Phone:</strong> {formData.organization.phone}</p>}
          {formData.organization.email && <p><strong>Email:</strong> {formData.organization.email}</p>}
        </div>
      </div>

      {/* Branch Summary */}
      <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
        <h3 className="font-medium text-slate-900 dark:text-white flex items-center mb-2">
          <Store className="w-4 h-4 mr-2" /> Main Branch
        </h3>
        <div className="text-sm text-slate-600 dark:text-slate-400 space-y-1">
          <p><strong>Name:</strong> {formData.branch.name}</p>
          {formData.branch.address && <p><strong>Address:</strong> {formData.branch.address}</p>}
        </div>
      </div>

      {/* Admin Summary */}
      <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
        <h3 className="font-medium text-slate-900 dark:text-white flex items-center mb-2">
          <Shield className="w-4 h-4 mr-2" /> Administrator
        </h3>
        <div className="text-sm text-slate-600 dark:text-slate-400 space-y-1">
          <p><strong>Username:</strong> {formData.admin.username}</p>
          <p><strong>Full Name:</strong> {formData.admin.full_name}</p>
          {formData.admin.email && <p><strong>Email:</strong> {formData.admin.email}</p>}
        </div>
      </div>

      {/* Settings Summary */}
      <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
        <h3 className="font-medium text-slate-900 dark:text-white flex items-center mb-2">
          <Settings className="w-4 h-4 mr-2" /> Settings
        </h3>
        <div className="text-sm text-slate-600 dark:text-slate-400 space-y-1">
          <p><strong>Currency:</strong> {formData.settings.currency}</p>
          <p><strong>Tax Rate:</strong> {formData.settings.tax_rate}%</p>
          <p><strong>Default Reorder Level:</strong> {formData.settings.low_stock_threshold} units</p>
          <p><strong>Expiring Soon:</strong> within {formData.settings.expiry_alert_days} days</p>
        </div>
      </div>
    </div>
  );

  const renderCurrentStep = () => {
    switch (STEPS[currentStep].id) {
      case 'organization': return renderOrganizationStep();
      case 'branch': return renderBranchStep();
      case 'admin': return renderAdminStep();
      case 'settings': return renderSettingsStep();
      case 'review': return renderReviewStep();
      default: return null;
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl">
        <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-8">
          {/* Logo */}
          <div className="flex justify-center mb-6">
            <div className="w-16 h-16 bg-blue-600 rounded-xl flex items-center justify-center overflow-hidden">
              <img src={appIcon} alt="Adurofie PMS" className="w-12 h-12 object-contain" />
            </div>
          </div>

          {/* Title */}
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Welcome to Adurofie PMS</h1>
            <p className="text-slate-600 dark:text-slate-300 mt-1">Let's set up your pharmacy management system</p>
          </div>

          {mode === 'connect' ? (
            renderConnect()
          ) : mode === 'cloud' ? (
            renderCloudJoin()
          ) : mode !== 'new' ? (
            renderModeChoice()
          ) : (
          <>
          {/* Step Indicator */}
          {renderStepIndicator()}

          {/* Error Alert */}
          {error && (
            <div className="mb-6">
              <Alert type="error" message={error} />
            </div>
          )}

          {/* Current Step Content */}
          <div className="mb-8">
            {renderCurrentStep()}
          </div>

          {/* Navigation Buttons */}
          <div className="flex justify-between">
            <Button
              variant="secondary"
              icon={ChevronLeft}
              onClick={prevStep}
              disabled={loading}
            >
              Back
            </Button>

            {currentStep < STEPS.length - 1 ? (
              <Button
                variant="primary"
                icon={ChevronRight}
                iconPosition="right"
                onClick={nextStep}
              >
                Continue
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={loading ? Loader2 : Check}
                onClick={handleSubmit}
                disabled={loading}
              >
                {loading ? 'Setting up...' : 'Complete Setup'}
              </Button>
            )}
          </div>
          </>
          )}
        </div>

        {/* Footer */}
        {mode === 'new' && (
          <div className="text-center mt-4 text-sm text-slate-500">
            This setup can only be run once. Make sure your information is correct.
          </div>
        )}
      </div>

      <RestoreBackupDialog
        isOpen={mode === 'restore'}
        mode="setup"
        onClose={() => setMode(null)}
        onRestored={handleRestored}
      />
    </div>
  );
};

export default Setup;
