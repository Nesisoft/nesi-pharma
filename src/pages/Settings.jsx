import React, { useState, useEffect, useRef } from 'react';
import { Card, Input, Button, Select, Alert, Badge, Modal } from '@/components/common';
import { Save, Building, Database, Bell, Palette, HardDrive, RefreshCw, CheckCircle, AlertCircle, Loader2, Key, Crown, Zap, Star, Check, History, Lock, Users, Barcode, ClipboardList, DollarSign, TrendingUp, PieChart, Calendar, Receipt, Printer } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { isElectron } from '@/hooks/useElectron';
import {
  getAvailablePrinters,
  getReceiptPrinterSettings,
  escapeHtml,
  RECEIPT_PRINTER_KEY,
  RECEIPT_PAPER_WIDTH_KEY,
  RECEIPT_PAPER_WIDTHS,
} from '@/services/receipt';
import api from '@/api/client';
import { notifySettingsChanged } from '@/services/runtimeSettings';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { FEATURES, updateFeatureConfig, getFeatureConfig, readSavedFeatureConfig } from '@/config/features';
import BackupSettings from '@/components/backup/BackupSettings';
import PlanComparison from '@/components/license/PlanComparison';
import { usePlanComparison } from '@/hooks/usePlanComparison';
import { useUpgradeHint } from '@/hooks/useUpgradeHint';
import { currentFreePlan, planForFeature } from '@/services/plans';
import { planTitle } from '@/services/upgradeHints';
import {
  getCurrentLicense,
  activateLicense,
  deactivateLicense,
  getLicenseHistory,
  getPlanUsage,
  verifyLicenseKey,
  checkServerConnection,
  applyFreePlanIfUnlicensed,
  runLicenceCheck,
  licenceWarnings,
  LICENCE_CHECKED_EVENT,
} from '@/services/license';
import {
  getNotificationSettings,
  updateNotificationSettings,
  requestNotificationPermission,
} from '@/services/notifications';
import toast from 'react-hot-toast';

// The settings the System tab edits, with their defaults
const SYSTEM_TAB_DEFAULTS = {
  currency: 'GHS',
  tax_rate: '0.00',
  low_stock_threshold: '10',
  expiry_alert_days: '90',
  receipt_header: '',
  receipt_footer: '',
  require_cash_session: false,
};

// The licence server's last answer about this PC's licence (licenceCheck.js)
const CHECK_STATUS_LABELS = {
  valid: 'Valid',
  revoked: 'Revoked',
  suspended: 'Suspended',
  expired: 'Expired',
  pharmacy_suspended: 'Pharmacy account suspended',
  pharmacy_deactivated: 'Pharmacy account deactivated',
  pharmacy_pending: 'Pharmacy account waiting for approval',
  pharmacy_inactive: 'Pharmacy account not active',
  activation_inactive: 'Not activated on this PC any more',
  activation_other_device: 'Activated on another PC',
  not_found: 'Licence key not recognised',
};

// Signed licences, on the License tab (getCurrentLicense().trust)
const trustLine = (trust) => {
  const date = (value) => (value ? new Date(value).toLocaleDateString() : '');
  switch (trust?.state) {
    case 'signed':
      return { label: 'Confirmed for this PC until', value: date(trust.until), problem: false };
    case 'unsigned':
      return { label: 'Confirmed for this PC', value: 'not yet: click Check now', problem: true };
    case 'other_device':
      return { label: 'Confirmed for this PC', value: 'no, it is activated on another PC', problem: true };
    case 'lease_ended':
      return { label: 'Confirmed for this PC', value: `no, the confirmation ran out on ${date(trust.until)}`, problem: true };
    case 'invalid':
      return { label: 'Confirmed for this PC', value: 'no, activate the licence again', problem: true };
    default:
      return null;
  }
};

// Licence enforcement, on the License tab (getCurrentLicense().enforcement)
const enforcementLine = (enforcement) => {
  const date = (value) => (value ? new Date(value).toLocaleDateString() : '');
  switch (enforcement?.state) {
    case 'warning':
      return { label: 'Features outside the free plan switch off on', value: date(enforcement.downgradeOn) };
    case 'due':
      return { label: 'Features outside the free plan switch off', value: 'tonight, or at the next start' };
    case 'downgraded':
      return { label: 'On the free plan since', value: date(enforcement.since) };
    default:
      return null;
  }
};

// How many are in use, under a plan limit ("3 in use", red when it is reached)
const usageLine = (usage, kind) => {
  if (!usage || typeof usage.used !== 'number') return null;
  const full = typeof usage.limit === 'number' && usage.limit >= 0 && usage.used >= usage.limit;
  return (
    <p
      className={`text-xs mt-1 ${full ? 'text-red-600 dark:text-red-400 font-medium' : 'text-slate-500 dark:text-slate-400'}`}
      data-testid={`plan-usage-${kind}`}
    >
      {usage.used.toLocaleString()} in use{full ? ': limit reached' : ''}
    </p>
  );
};

// A plan limit: -1 is unlimited; a missing one shows a dash
const formatLimit = (value) => {
  if (value === -1) return '∞';
  return typeof value === 'number' ? value.toLocaleString() : '–';
};

const formatDateTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

export const Settings = () => {
  const { organizationId, hasPermission, isAdmin } = useAuth();
  const { hasCashReconciliation, hasNotifications, refreshFeatures } = useFeatures();
  const canManageBackups = hasPermission('settings.manage_backups');
  // Activating, deactivating and checking the licence on demand are for admins
  const canManageLicence = Boolean(isAdmin);
  // A link can open a tab directly, e.g. #/settings?tab=backup from the backup banner
  const location = useLocation();
  const [activeTab, setActiveTab] = useState(() => new URLSearchParams(location.search).get('tab') || 'pharmacy');
  // Requiring a cash session needs Cash Reconciliation: which plan has it (System tab)
  const cashUpHint = useUpgradeHint(FEATURES.MODULES.CASH_RECONCILIATION, {
    active: !hasCashReconciliation && activeTab === 'system',
  });
  // ...also when already on Settings (the link only changes the query)
  useEffect(() => {
    const tab = new URLSearchParams(location.search).get('tab');
    if (tab) setActiveTab(tab);
  }, [location.search, location.key]);
  const [loading, setLoading] = useState(false);

  // Pharmacy Settings
  const [pharmacyData, setPharmacyData] = useState({
    name: '',
    address: '',
    phone: '',
    email: '',
    tax_number: '',
  });

  // System Settings
  const [systemSettings, setSystemSettings] = useState(SYSTEM_TAB_DEFAULTS);

  // Feature Settings
  const [features, setFeatures] = useState({});
  // Switches changed on the Features tab and not saved yet. Only these are
  // saved, over the latest saved features: the free plan may have changed
  // others since the page loaded (src/services/license.js)
  const changedSwitches = useRef({});

  // License Settings
  const [licenseInfo, setLicenseInfo] = useState(null);
  // What the plan allows and what is in use (GET /licenses/limits)
  const [planUsage, setPlanUsage] = useState(null);
  const [licenseKey, setLicenseKey] = useState('');
  const [licenseHistory, setLicenseHistory] = useState([]);
  const [activatingLicense, setActivatingLicense] = useState(false);
  const [verifyingLicense, setVerifyingLicense] = useState(false);
  const [licenseVerification, setLicenseVerification] = useState(null);
  const [showDeactivateConfirm, setShowDeactivateConfirm] = useState(false);
  const [serverConnected, setServerConnected] = useState(null);
  const [checkingLicence, setCheckingLicence] = useState(false);
  // Plans on offer: from the licence server (the admin platform), else the
  // last answer, else the built-in table (src/services/plans.js)
  const {
    comparison: planComparison,
    refreshing: loadingPlans,
    refresh: refreshPlanComparison,
  } = usePlanComparison();

  // Notification Settings
  const [notificationSettings, setNotificationSettings] = useState({
    enabled: true,
    stockAlerts: { enabled: true, criticalThreshold: 25 },
    expiryAlerts: { enabled: true, warningDays: 30, criticalDays: 7 },
    cashSessionAlerts: { enabled: true, longSessionHours: 8, criticalSessionHours: 12 },
    actionConfirmations: { enabled: true },
  });
  const [notificationPermission, setNotificationPermission] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'denied'
  );

  // Printer Settings (Electron only)
  const [printers, setPrinters] = useState([]);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [selectedPrinter, setSelectedPrinter] = useState(
    () => getReceiptPrinterSettings().printerName
  );
  const [paperWidth, setPaperWidth] = useState(() => getReceiptPrinterSettings().paperWidth);
  const [printerTestStatus, setPrinterTestStatus] = useState(null);
  const isDesktopApp = isElectron();

  useEffect(() => {
    if (organizationId) {
      loadSettings();
    }
    // Load notification settings
    const notifSettings = getNotificationSettings();
    setNotificationSettings(notifSettings);

    // Load printers if in desktop app
    if (isDesktopApp) {
      loadPrinters();
    }
  }, [organizationId, isDesktopApp]);

  const loadSettings = async () => {
    if (!organizationId) return;

    try {
      // Load pharmacy info from API
      const orgResponse = await api.get('/organizations/current');
      if (orgResponse.success && orgResponse.data) {
        const org = orgResponse.data;
        setPharmacyData({
          name: org.name || '',
          address: org.address || '',
          phone: org.phone || '',
          email: org.email || '',
          tax_number: org.tax_number || '',
        });
      }

      // Load system settings from API (only the ones the System tab edits)
      const settingsResponse = await api.get('/system-settings');
      if (settingsResponse.success && settingsResponse.data) {
        const settingsObj = {};
        settingsResponse.data.forEach(s => {
          if (s.setting_key in SYSTEM_TAB_DEFAULTS) settingsObj[s.setting_key] = s.setting_value;
        });
        setSystemSettings(prev => ({ ...prev, ...settingsObj }));
      }

      // Load feature config
      const featureConfig = await getFeatureConfig(organizationId);
      setFeatures(featureConfig);
    } catch (error) {
      console.error('Error loading settings:', error);
      toast.error('Failed to load settings');
    }
  };

  const handlePharmacyChange = (e) => {
    setPharmacyData({ ...pharmacyData, [e.target.name]: e.target.value });
  };

  const handleSystemChange = (e) => {
    setSystemSettings({ ...systemSettings, [e.target.name]: e.target.value });
  };

  // Whether this pharmacy's plan includes a feature: the licence's features,
  // or the free plan's for a PC without a licence (getCurrentLicense). Not
  // known until the licence has loaded.
  const planIncludes = (featureKey) => licenseInfo?.features?.[featureKey] === true;

  // A feature can be switched off, but switched on only if the plan includes it
  const handleFeatureToggle = (featureKey) => {
    const value = !features[featureKey];
    if (value && !planIncludes(featureKey)) return;
    changedSwitches.current = { ...changedSwitches.current, [featureKey]: value };
    setFeatures({ ...features, [featureKey]: value });
  };

  const savePharmacySettings = async () => {
    setLoading(true);
    try {
      await api.put('/organizations/current', pharmacyData);
      // Receipts print these details: read them again
      notifySettingsChanged();
      toast.success('Pharmacy settings saved successfully');
    } catch (error) {
      console.error('Error saving pharmacy settings:', error);
      toast.error('Failed to save settings');
    } finally {
      setLoading(false);
    }
  };

  const saveSystemSettings = async () => {
    const reorderLevel = String(systemSettings.low_stock_threshold ?? '').trim();
    if (!/^\d+$/.test(reorderLevel)) {
      toast.error('Default Reorder Level must be a whole number, 0 or more');
      return;
    }
    const expiringDays = String(systemSettings.expiry_alert_days ?? '').trim();
    if (!/^\d+$/.test(expiringDays) || Number(expiringDays) < 1 || Number(expiringDays) > 365) {
      toast.error('Expiring Soon must be a whole number of days from 1 to 365');
      return;
    }
    setLoading(true);
    try {
      // Save this tab's settings only: writing back other settings (such as
      // feature_config) from the copy loaded with the page would undo changes
      // made since
      for (const key of Object.keys(SYSTEM_TAB_DEFAULTS)) {
        const value = systemSettings[key];
        await api.post('/system-settings', {
          setting_key: key,
          setting_value: typeof value === 'boolean' ? String(value) : value,
          setting_type: typeof value === 'boolean' ? 'boolean' : 'string',
        });
      }
      // The till and receipts read these (runtime settings): read them again
      notifySettingsChanged();
      toast.success('System settings saved successfully');
    } catch (error) {
      console.error('Error saving system settings:', error);
      toast.error('Failed to save settings');
    } finally {
      setLoading(false);
    }
  };

  const saveFeatureSettings = async () => {
    setLoading(true);
    try {
      // The switches changed here, over the latest saved features (never
      // switching on a feature the plan doesn't include)
      const changed = Object.fromEntries(
        Object.entries(changedSwitches.current).filter(([key, on]) => !on || planIncludes(key))
      );
      const latest = (await readSavedFeatureConfig()) || features;
      if (!(await updateFeatureConfig({ ...latest, ...changed }))) {
        throw new Error('The feature settings were not saved');
      }
      changedSwitches.current = {};
      toast.success('Feature settings saved successfully. Please refresh the page.');
    } catch (error) {
      console.error('Error saving feature settings:', error);
      toast.error('Failed to save settings');
    } finally {
      setLoading(false);
    }
  };

  // Printer Functions (Electron Desktop Only)
  const loadPrinters = async () => {
    if (!isDesktopApp) return;

    setLoadingPrinters(true);
    try {
      const result = await getAvailablePrinters();
      if (result.success) {
        setPrinters(result.printers);
      }
    } catch (error) {
      console.error('Error loading printers:', error);
    } finally {
      setLoadingPrinters(false);
    }
  };

  const savePrinterSettings = () => {
    if (selectedPrinter) {
      localStorage.setItem(RECEIPT_PRINTER_KEY, selectedPrinter);
      localStorage.setItem(RECEIPT_PAPER_WIDTH_KEY, String(paperWidth));
      toast.success('Default printer saved');
    }
  };

  const testPrint = async () => {
    if (!selectedPrinter) {
      toast.error('Please select a printer first');
      return;
    }

    setPrinterTestStatus('testing');
    try {
      const testHtml = `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: monospace; font-size: 12px; padding: 5mm; width: ${paperWidth}mm; }
            .center { text-align: center; }
            .divider { border-top: 1px dashed #000; margin: 3mm 0; }
          </style>
        </head>
        <body>
          <div class="center"><strong>TEST PRINT</strong></div>
          <div class="divider"></div>
          <p>Printer: ${escapeHtml(selectedPrinter)}</p>
          <p>Paper: ${paperWidth} mm</p>
          <p>Date: ${new Date().toLocaleString()}</p>
          <div class="divider"></div>
          <p class="center">If you can read this,</p>
          <p class="center">your printer is working!</p>
          <div class="divider"></div>
          <p class="center">Adurofie PMS</p>
        </body>
        </html>
      `;

      const result = await window.electronAPI.printSilent({
        printerName: selectedPrinter,
        html: testHtml,
        pageSize: { width: paperWidth * 1000, height: 100000 },
      });

      if (result.success) {
        setPrinterTestStatus('success');
        toast.success('Test print sent successfully');
      } else {
        setPrinterTestStatus('error');
        toast.error(result.failureReason || 'Test print failed');
      }
    } catch (error) {
      console.error('Test print error:', error);
      setPrinterTestStatus('error');
      toast.error('Failed to send test print');
    }

    // Reset status after 3 seconds
    setTimeout(() => setPrinterTestStatus(null), 3000);
  };

  // Plans on offer (Settings > License)
  const refreshPlans = async () => {
    const latest = await refreshPlanComparison();
    if (latest?.source !== 'server') return;
    // The admin platform's latest plans: a PC without a licence follows its
    // free plan, and the licence card shows that plan's limits
    if (await applyFreePlanIfUnlicensed({ refresh: false })) {
      refreshFeatures();
      // The Features tab shows the new features, keeping unsaved switches
      const latest = await getFeatureConfig(organizationId);
      setFeatures({ ...latest, ...changedSwitches.current });
    }
    loadLicenseInfo();
  };

  // Each time the License or Features tab opens (the loaders are new
  // functions on every render, so listing them would reload on every render)
  useEffect(() => {
    if (activeTab === 'license') {
      loadLicenseInfo();
      refreshPlans();
    }
    if (activeTab === 'features') {
      loadLicenseInfo();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // A licence check finished (e.g. the one at sign-in): show what it found
  useEffect(() => {
    if (activeTab !== 'license' && activeTab !== 'features') return undefined;
    const onChecked = () => loadLicenseInfo();
    window.addEventListener(LICENCE_CHECKED_EVENT, onChecked);
    return () => window.removeEventListener(LICENCE_CHECKED_EVENT, onChecked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Settings > License > Check now (admins): ask the licence server at once
  const handleCheckLicenceNow = async () => {
    setCheckingLicence(true);
    try {
      const { result } = await runLicenceCheck({ force: true, pollMs: 2000 });
      const outcome = result?.outcome;
      if (!result) {
        toast('The licence server has not answered yet. The result will show here when it does.');
      } else if (outcome === 'valid') {
        toast.success(result.changed ? 'Licence checked: your plan was updated.' : 'Licence checked: it is valid.');
      } else if (outcome === 'unreachable') {
        toast.error('Could not reach the licence server. Check the internet connection and try again.');
      } else if (['revoked', 'suspended', 'expired', 'pharmacy_inactive', 'not_found'].includes(outcome)) {
        toast.error('The licence server has a problem with this licence. See the warning below.');
      } else if (outcome === 'busy') {
        toast.error('A backup or restore is running. Try again in a minute.');
      } else if (outcome === 'disabled') {
        toast.error('This copy of the app has no licence server address, so it cannot check the licence.');
      }
      await loadLicenseInfo();
    } catch (error) {
      console.error('Error checking the licence:', error);
      toast.error(error.message || 'Could not check the licence');
    } finally {
      setCheckingLicence(false);
    }
  };

  // License Functions
  const loadLicenseInfo = async () => {
    try {
      const info = await getCurrentLicense(organizationId);
      setLicenseInfo(info);
      setPlanUsage(await getPlanUsage());
      const history = await getLicenseHistory(organizationId);
      setLicenseHistory(history);
    } catch (error) {
      console.error('Error loading license info:', error);
    }
  };

  const handleActivateLicense = async () => {
    if (!licenseKey.trim()) {
      toast.error('Please enter a license key');
      return;
    }

    setActivatingLicense(true);
    try {
      const result = await activateLicense(licenseKey, pharmacyData.name);
      toast.success(`License activated! Tier: ${result.tierName}. Refreshing app...`);
      setLicenseKey('');
      setLicenseVerification(null);

      // Immediately refresh license info to update the UI
      await loadLicenseInfo();
      setActivatingLicense(false);

      // Reload the page after a short delay to refresh features globally
      setTimeout(() => {
        window.location.reload();
      }, 1500);
    } catch (error) {
      console.error('Error activating license:', error);
      toast.error(error.message || 'Failed to activate license');
      setActivatingLicense(false);
    }
  };

  const handleDeactivateLicense = async () => {
    try {
      await deactivateLicense();
      toast.success(`License deactivated. This PC now uses the free ${planTitle(currentFreePlan().name)}. Refreshing app...`);
      setShowDeactivateConfirm(false);

      // Reload the page after a short delay to allow toast to be seen and features to update
      setTimeout(() => {
        window.location.reload();
      }, 1500);
    } catch (error) {
      console.error('Error deactivating license:', error);
      toast.error(error.message || 'Failed to deactivate license');
    }
  };

  const handleVerifyLicense = async () => {
    if (!licenseKey.trim()) {
      toast.error('Please enter a license key');
      return;
    }

    setVerifyingLicense(true);
    setLicenseVerification(null);

    try {
      const result = await verifyLicenseKey(licenseKey);
      setLicenseVerification(result);
      if (result.valid) {
        toast.success(`License verified: ${result.tierName} tier`);
      } else {
        toast.error(result.error || 'Invalid license key');
      }
    } catch (error) {
      console.error('Error verifying license:', error);
      toast.error(error.message || 'Failed to verify license');
      setLicenseVerification({ valid: false, error: error.message });
    } finally {
      setVerifyingLicense(false);
    }
  };

  const handleCheckServerConnection = async () => {
    const result = await checkServerConnection();
    setServerConnected(result.connected);
    if (result.connected) {
      toast.success('Connected to license server');
    } else {
      toast.error('Cannot connect to license server');
    }
  };

  const getTierIcon = (tier) => {
    switch (tier) {
      case 'enterprise': return Crown;
      case 'professional': return Zap;
      case 'standard': return Star;
      default: return Key;
    }
  };

  const getTierColor = (tier) => {
    switch (tier) {
      case 'enterprise': return 'text-purple-600 bg-purple-100';
      case 'professional': return 'text-amber-600 bg-amber-100';
      case 'standard': return 'text-blue-600 bg-blue-100';
      default: return 'text-slate-600 dark:text-slate-300 bg-slate-100';
    }
  };

  const tabs = [
    { id: 'pharmacy', label: 'Pharmacy Info', icon: Building },
    { id: 'system', label: 'System', icon: Database },
    { id: 'features', label: 'Features', icon: Palette },
    { id: 'license', label: 'License', icon: Key },
    ...(canManageBackups ? [{ id: 'backup', label: 'Backup & Restore', icon: HardDrive }] : []),
    // Only show the notifications tab if the plan's Notifications feature is on
    ...(hasNotifications ? [{ id: 'notifications', label: 'Notifications', icon: Bell }] : []),
    // Only show printer tab in desktop app
    ...(isDesktopApp ? [{ id: 'printer', label: 'Receipt Printer', icon: Printer }] : []),
  ];

  const featureList = [
    {
      key: FEATURES.MODULES.CUSTOMERS,
      label: 'Customer Management',
      description: 'Track customer information and purchase history',
    },
    {
      key: FEATURES.MODULES.PRESCRIPTIONS,
      label: 'Prescription Management',
      description: 'Manage prescriptions and dispensing records',
    },
    {
      key: FEATURES.MODULES.SUPPLIERS,
      label: 'Supplier Management',
      description: 'Track supplier information and purchase orders',
    },
    {
      key: FEATURES.MODULES.BARCODE_SCANNING,
      label: 'Barcode Scanning',
      description: 'Enable barcode scanner support for products',
    },
    {
      key: FEATURES.MODULES.ADVANCED_REPORTS,
      label: 'Advanced Reporting',
      description: 'Detailed reports, trends, and forecasting',
    },
    {
      key: FEATURES.MODULES.AUDIT_LOG,
      label: 'Audit Logging',
      description: 'Track all user actions for security and compliance',
    },
  ];

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Settings</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">Configure your pharmacy management system</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Sidebar */}
        <div className="lg:col-span-1">
          <Card>
            <nav className="space-y-1">
              {tabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`w-full flex items-center px-4 py-3 rounded-lg transition-colors ${
                      activeTab === tab.id
                        ? 'bg-blue-50 text-blue-600'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-5 h-5 mr-3" />
                    <span className="font-medium">{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          </Card>
        </div>

        {/* Content */}
        <div className="lg:col-span-3">
          {activeTab === 'pharmacy' && (
            <Card title="Pharmacy Information" subtitle="Update your pharmacy details">
              <div className="space-y-4">
                <Input
                  label="Pharmacy Name"
                  name="name"
                  value={pharmacyData.name}
                  onChange={handlePharmacyChange}
                />
                <Input
                  label="Address"
                  name="address"
                  value={pharmacyData.address}
                  onChange={handlePharmacyChange}
                />
                <div className="grid grid-cols-2 gap-4">
                  <Input
                    label="Phone"
                    name="phone"
                    value={pharmacyData.phone}
                    onChange={handlePharmacyChange}
                  />
                  <Input
                    label="Email"
                    name="email"
                    type="email"
                    value={pharmacyData.email}
                    onChange={handlePharmacyChange}
                  />
                </div>
                <Input
                  label="Tax/VAT Number"
                  name="tax_number"
                  value={pharmacyData.tax_number}
                  onChange={handlePharmacyChange}
                  maxLength={50}
                  helperText="Printed on receipts"
                />
                <div className="flex justify-end pt-4">
                  <Button
                    variant="primary"
                    icon={Save}
                    onClick={savePharmacySettings}
                    disabled={loading}
                  >
                    {loading ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {activeTab === 'system' && (
            <Card title="System Settings" subtitle="Configure system defaults">
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <Input
                    label="Currency"
                    name="currency"
                    value={systemSettings.currency}
                    onChange={handleSystemChange}
                  />
                  <Input
                    label="Tax Rate (%)"
                    name="tax_rate"
                    type="number"
                    step="0.01"
                    value={systemSettings.tax_rate}
                    onChange={handleSystemChange}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <Input
                    label="Default Reorder Level"
                    name="low_stock_threshold"
                    type="number"
                    min="0"
                    step="1"
                    value={systemSettings.low_stock_threshold}
                    onChange={handleSystemChange}
                    helperText="New products start with this reorder level. Each product's own level decides when its stock is low."
                  />
                  <Input
                    label="Expiring Soon (days)"
                    name="expiry_alert_days"
                    type="number"
                    min="1"
                    max="365"
                    step="1"
                    value={systemSettings.expiry_alert_days}
                    onChange={handleSystemChange}
                    helperText="Batches expiring within this many days show as expiring soon on the Dashboard, Inventory, Expiry and Reports pages."
                  />
                </div>

                {/* Cash Session Requirement Toggle - only with the Cash Reconciliation feature */}
                {hasCashReconciliation ? (
                  <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                          Require Cash Session for POS
                        </label>
                        <p className="text-sm text-slate-500 mt-1">
                          When on, each user must open their own till before they can sell, and a refund paid in cash needs an open till in the branch
                        </p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={systemSettings.require_cash_session === true || systemSettings.require_cash_session === 'true'}
                          onChange={(e) => setSystemSettings({ ...systemSettings, require_cash_session: e.target.checked })}
                          className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white dark:bg-slate-800 after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                    <div className="flex items-center justify-between opacity-60">
                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                          Require Cash Session for POS
                          {cashUpHint.planName && (
                            <Badge variant="secondary" size="sm" className="ml-2">{planTitle(cashUpHint.planName)}</Badge>
                          )}
                        </label>
                        <p className="text-sm text-slate-500 mt-1">
                          Needs Cash Reconciliation.{!cashUpHint.pending && ` ${cashUpHint.message}`}
                        </p>
                      </div>
                      <Lock className="w-5 h-5 text-slate-400" />
                    </div>
                  </div>
                )}

                <Input
                  label="Receipt Header"
                  name="receipt_header"
                  value={systemSettings.receipt_header}
                  onChange={handleSystemChange}
                  placeholder="Thank you for your patronage"
                />
                <Input
                  label="Receipt Footer"
                  name="receipt_footer"
                  value={systemSettings.receipt_footer}
                  onChange={handleSystemChange}
                  placeholder="Health is Wealth"
                />
                <div className="flex justify-end pt-4">
                  <Button
                    variant="primary"
                    icon={Save}
                    onClick={saveSystemSettings}
                    disabled={loading}
                  >
                    {loading ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {activeTab === 'features' && (
            <Card
              title="Feature Configuration"
              subtitle={
                <span className="inline-flex items-center space-x-2">
                  <span>Current Plan:</span>
                  <Badge variant="primary">{licenseInfo?.tierName || '…'}</Badge>
                  {licenseInfo?.onFreePlan && <Badge variant="danger">On the free plan</Badge>}
                </span>
              }
            >
              <div className="space-y-4">
                <Alert
                  type="info"
                  message="Switch off the features your pharmacy doesn't use. Features your plan doesn't include can't be switched on: compare the plans on the License tab."
                />
                {licenseInfo?.downgraded && (
                  <Alert
                    type="error"
                    message="The licence server keeps refusing this licence, so only the free plan's features (and backups) can be switched on. The License tab says why; the rest come back on as soon as the licence server confirms the licence."
                  />
                )}
                {licenseInfo?.unconfirmed && (
                  <Alert
                    type="error"
                    message="The licence server hasn't confirmed this licence for this PC, so only the free plan's features (and backups, if your plan has them) can be switched on. The License tab says what to do."
                  />
                )}

                {featureList.map((feature) => {
                  const on = Boolean(features[feature.key]);
                  const inPlan = planIncludes(feature.key);
                  // Which plan on offer includes it (from the plans list); none
                  // named while this licence's own features aren't known
                  const otherPlan = licenseInfo && !inPlan && licenseInfo.featuresKnown !== false
                    ? planForFeature(feature.key, planComparison, { currentPlanCode: licenseInfo.planCode })
                    : null;
                  return (
                    <div
                      key={feature.key}
                      className="flex items-start justify-between p-4 border border-slate-200 dark:border-slate-700 rounded-lg hover:border-blue-300 transition-colors"
                    >
                      <div className="flex-1">
                        <div className="flex items-center space-x-2">
                          <h4 className="font-medium text-slate-900 dark:text-white">{feature.label}</h4>
                          {licenseInfo && !inPlan && (
                            <Badge variant="warning" size="sm">
                              {licenseInfo.onFreePlan
                                ? 'Off while on the free plan'
                                : otherPlan
                                  ? `In the ${planTitle(otherPlan.name)}`
                                  : 'Not in your plan'}
                            </Badge>
                          )}
                        </div>
                        <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">{feature.description}</p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer ml-4">
                        <input
                          type="checkbox"
                          aria-label={feature.label}
                          checked={on}
                          onChange={() => handleFeatureToggle(feature.key)}
                          disabled={!on && !inPlan}
                          className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white dark:bg-slate-800 after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600 peer-disabled:opacity-50 peer-disabled:cursor-not-allowed"></div>
                      </label>
                    </div>
                  );
                })}

                <div className="flex justify-end pt-4">
                  <Button
                    variant="primary"
                    icon={Save}
                    onClick={saveFeatureSettings}
                    disabled={loading}
                  >
                    {loading ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {activeTab === 'license' && (
            <div className="space-y-6">
              {/* Current License Status */}
              <Card title="License Status" subtitle="Your current subscription">
                <div className="space-y-4">
                  {!licenseInfo ? (
                    <div className="text-center py-4">
                      <Button variant="secondary" onClick={loadLicenseInfo}>
                        Load License Info
                      </Button>
                    </div>
                  ) : (
                    <>
                      {/* License Badge */}
                      <div className={`bg-slate-50 dark:bg-slate-800 flex items-center justify-between p-4 rounded-lg ${licenseInfo.active ? 'bg-green-50 border border-green-200' : 'bg-slate-50 border border-slate-200'}`}>
                        <div className="flex items-center space-x-4">
                          <div className={`w-12 h-12 rounded-lg flex items-center justify-center ${getTierColor(licenseInfo.tier)}`}>
                            {React.createElement(getTierIcon(licenseInfo.tier), { className: 'w-6 h-6' })}
                          </div>
                          <div>
                            <h4 className="font-semibold text-lg text-slate-900 dark:text-white">{licenseInfo.tierName}</h4>
                            <p className="text-sm text-slate-600 dark:text-slate-300">
                              {licenseInfo.downgraded ? (
                                <span className="text-red-600 font-medium">
                                  On the free plan since {new Date(licenseInfo.enforcement.since).toLocaleDateString()}: features outside it are switched off
                                </span>
                              ) : licenseInfo.unconfirmed ? (
                                <span className="text-red-600 font-medium">
                                  On the free plan until the licence server confirms this licence for this PC
                                </span>
                              ) : licenseInfo.active ? (
                                <>
                                  <span className="text-green-600 font-medium">Active</span>
                                  {licenseInfo.expiresAt && (
                                    <span className="text-slate-500"> • Expires: {new Date(licenseInfo.expiresAt).toLocaleDateString()}</span>
                                  )}
                                </>
                              ) : licenseInfo.licensed && licenseInfo.isExpired ? (
                                <span className="text-red-600 font-medium">
                                  Expired on {new Date(licenseInfo.expiresAt).toLocaleDateString()}
                                </span>
                              ) : (
                                <span className="text-slate-500">Free tier - No license</span>
                              )}
                            </p>
                          </div>
                        </div>
                        {licenseInfo.licensed && canManageLicence && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowDeactivateConfirm(true)}
                            className="text-red-600 hover:text-red-700 hover:bg-red-50"
                          >
                            Deactivate
                          </Button>
                        )}
                      </div>

                      {/* License Details */}
                      {licenseInfo.licenseKey && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                            <p className="text-sm text-slate-600 dark:text-slate-300 mb-1">License Key</p>
                            <p className="font-mono text-slate-900 dark:text-white">{licenseInfo.licenseKey}</p>
                          </div>
                          {licenseInfo.duration && (
                            <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                              <p className="text-sm text-slate-600 dark:text-slate-300 mb-1">License Duration</p>
                              <p className="font-medium text-slate-900 dark:text-white">{licenseInfo.duration} days</p>
                            </div>
                          )}
                          {licenseInfo.validFrom && (
                            <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                              <p className="text-sm text-slate-600 dark:text-slate-300 mb-1">Valid From</p>
                              <p className="font-medium text-slate-900 dark:text-white">{new Date(licenseInfo.validFrom).toLocaleDateString()}</p>
                            </div>
                          )}
                          {licenseInfo.activatedAt && (
                            <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                              <p className="text-sm text-slate-600 dark:text-slate-300 mb-1">Activated On</p>
                              <p className="font-medium text-slate-900 dark:text-white">{new Date(licenseInfo.activatedAt).toLocaleDateString()}</p>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Usage Limits */}
                      <div className="grid grid-cols-3 gap-4">
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg text-center">
                          <p className="text-2xl font-bold text-slate-900 dark:text-white">
                            {formatLimit(planUsage?.users?.limit ?? licenseInfo.limits?.users)}
                          </p>
                          <p className="text-sm text-slate-600 dark:text-slate-300">Users</p>
                          {usageLine(planUsage?.users, 'users')}
                        </div>
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg text-center">
                          <p className="text-2xl font-bold text-slate-900 dark:text-white">
                            {formatLimit(planUsage?.branches?.limit ?? licenseInfo.limits?.branches)}
                          </p>
                          <p className="text-sm text-slate-600 dark:text-slate-300">Branches</p>
                          {usageLine(planUsage?.branches, 'branches')}
                        </div>
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg text-center">
                          <p className="text-2xl font-bold text-slate-900 dark:text-white">
                            {formatLimit(planUsage?.products?.limit ?? licenseInfo.limits?.products)}
                          </p>
                          <p className="text-sm text-slate-600 dark:text-slate-300">Products</p>
                          {usageLine(planUsage?.products, 'products')}
                        </div>
                      </div>

                      {/* What the last check with the licence server found */}
                      {licenseInfo.licensed && (
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg space-y-3" data-testid="licence-check">
                          <div className="flex items-start justify-between gap-4">
                            <div className="space-y-1 text-sm">
                              <p className="font-medium text-slate-900 dark:text-white">Licence check</p>
                              <p className="text-slate-600 dark:text-slate-300">
                                Last checked: {formatDateTime(licenseInfo.lastCheckedAt) || 'not yet'}
                                {licenseInfo.lastCheckedAt && licenseInfo.checkError && (
                                  <span className="text-amber-700 dark:text-amber-300"> (could not reach the licence server)</span>
                                )}
                              </p>
                              <p className="text-slate-600 dark:text-slate-300">
                                Last verified by the licence server: {formatDateTime(licenseInfo.lastVerifiedAt) || 'not yet'}
                              </p>
                              {licenseInfo.checkStatus && (
                                <p className="text-slate-600 dark:text-slate-300">
                                  Licence server's answer: <span className="font-medium">{CHECK_STATUS_LABELS[licenseInfo.checkStatus] || licenseInfo.checkStatus}</span>
                                </p>
                              )}
                              {enforcementLine(licenseInfo.enforcement) && (
                                <p className="text-red-700 dark:text-red-300" data-testid="licence-enforcement">
                                  {enforcementLine(licenseInfo.enforcement).label}:{' '}
                                  <span className="font-medium">{enforcementLine(licenseInfo.enforcement).value}</span>
                                </p>
                              )}
                              {trustLine(licenseInfo.trust) && (
                                <p
                                  className={trustLine(licenseInfo.trust).problem ? 'text-red-700 dark:text-red-300' : 'text-slate-600 dark:text-slate-300'}
                                  data-testid="licence-trust"
                                >
                                  {trustLine(licenseInfo.trust).label}:{' '}
                                  <span className="font-medium">{trustLine(licenseInfo.trust).value}</span>
                                </p>
                              )}
                            </div>
                            {canManageLicence && (
                              <Button
                                variant="secondary"
                                size="sm"
                                icon={RefreshCw}
                                onClick={handleCheckLicenceNow}
                                disabled={checkingLicence}
                              >
                                {checkingLicence ? 'Checking...' : 'Check now'}
                              </Button>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            The app checks the licence with the licence server when someone signs in (at most once an hour) and every 12 hours while it runs. If the licence server keeps refusing the licence, features outside the free plan are switched off after 14 days (your data and backups are kept), and come back on as soon as it confirms the licence.
                          </p>
                        </div>
                      )}

                      {licenceWarnings(licenseInfo).map((warning) => (
                        <Alert key={warning.kind} type={warning.severity} message={warning.message} />
                      ))}
                    </>
                  )}
                </div>
              </Card>

              {/* Activate License (admins only) */}
              {!canManageLicence ? (
                <Card title="Activate License" subtitle="Enter a license key to unlock features">
                  <Alert type="info" message="Only an administrator can activate or deactivate the licence." />
                </Card>
              ) : (
              <Card title="Activate License" subtitle="Enter a license key to unlock features">
                <div className="space-y-4">
                  {/* Step 1: Check Server Connection */}
                  <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="font-medium text-slate-900 dark:text-white">Step 1: Connect to License Server</p>
                        <p className="text-sm text-slate-500 dark:text-slate-400">
                          {serverConnected === null
                            ? 'Check connection to the license server before proceeding'
                            : serverConnected
                              ? 'Connected to license server'
                              : 'Cannot connect to license server. Please check your network.'}
                        </p>
                      </div>
                      <Button
                        variant={serverConnected ? 'secondary' : 'primary'}
                        size="sm"
                        onClick={handleCheckServerConnection}
                      >
                        {serverConnected === null ? 'Check Server' : serverConnected ? '✓ Connected' : 'Retry'}
                      </Button>
                    </div>
                  </div>

                  {/* Step 2: Enter and Verify License Key (only shown after server connected) */}
                  {serverConnected && (
                    <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg space-y-3">
                      <div>
                        <p className="font-medium text-slate-900 dark:text-white">Step 2: Verify License Key</p>
                        <p className="text-sm text-slate-500 dark:text-slate-400">Enter your license key and verify it</p>
                      </div>
                      <div className="flex gap-3">
                        <div className="flex-1">
                          <Input
                            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
                            value={licenseKey}
                            onChange={(e) => {
                              setLicenseKey(e.target.value.toUpperCase());
                              setLicenseVerification(null);
                            }}
                            className="font-mono"
                          />
                        </div>
                        <Button
                          variant="primary"
                          onClick={handleVerifyLicense}
                          disabled={verifyingLicense || !licenseKey.trim()}
                        >
                          {verifyingLicense ? 'Verifying...' : 'Verify'}
                        </Button>
                      </div>

                      {/* Verification Result */}
                      {licenseVerification && (
                        <div className={`p-4 rounded-lg ${
                          licenseVerification.valid
                            ? licenseVerification.offlineValidation
                              ? 'bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800'
                              : 'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800'
                            : 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800'
                        }`}>
                          {licenseVerification.valid ? (
                            <div className="flex items-center space-x-3">
                              <CheckCircle className={`w-5 h-5 ${licenseVerification.offlineValidation ? 'text-yellow-600' : 'text-green-600'}`} />
                              <div>
                                <p className={`font-medium ${licenseVerification.offlineValidation ? 'text-yellow-800 dark:text-yellow-200' : 'text-green-800 dark:text-green-200'}`}>
                                  {licenseVerification.offlineValidation ? 'License Format Valid (Offline)' : 'License Valid'}
                                </p>
                                <p className={`text-sm ${licenseVerification.offlineValidation ? 'text-yellow-600 dark:text-yellow-300' : 'text-green-600 dark:text-green-300'}`}>
                                  Tier: {licenseVerification.tierName} | Status: {licenseVerification.status || 'Ready to activate'}
                                </p>
                                {licenseVerification.offlineValidation && (
                                  <p className="text-xs text-yellow-600 dark:text-yellow-400 mt-1">
                                    Server unavailable. Online verification recommended before activation.
                                  </p>
                                )}
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center space-x-3">
                              <AlertCircle className="w-5 h-5 text-red-600" />
                              <div>
                                <p className="font-medium text-red-800 dark:text-red-200">Invalid License</p>
                                <p className="text-sm text-red-600 dark:text-red-300">{licenseVerification.error}</p>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 3: Activate License (only shown after successful verification) */}
                  {serverConnected && licenseVerification?.valid && (
                    <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg space-y-3">
                      <div>
                        <p className="font-medium text-slate-900 dark:text-white">Step 3: Activate License</p>
                        <p className="text-sm text-slate-500 dark:text-slate-400">
                          Activate your {licenseVerification.tierName} license to unlock features
                        </p>
                      </div>
                      <Button
                        variant="primary"
                        icon={Key}
                        onClick={handleActivateLicense}
                        disabled={activatingLicense}
                        className="w-full"
                      >
                        {activatingLicense ? 'Activating...' : `Activate ${licenseVerification.tierName} License`}
                      </Button>
                    </div>
                  )}

                  <p className="text-sm text-slate-500 dark:text-slate-400 text-center">
                    Need a license key? Contact sales or visit our website.
                  </p>
                </div>
              </Card>
              )}

              <PlanComparison
                comparison={planComparison}
                license={licenseInfo}
                onRefresh={refreshPlans}
                refreshing={loadingPlans}
              />

              {/* License History */}
              {licenseHistory.length > 0 && (
                <Card title="License History" subtitle="Previous license activations">
                  <div className="divide-y divide-slate-100 dark:divide-slate-700">
                    {licenseHistory.map((license) => (
                      <div key={license.id} className="py-3 flex items-center justify-between">
                        <div>
                          <div className="flex items-center space-x-2">
                            <p className="font-medium text-slate-900 dark:text-white">{license.tierName}</p>
                            <Badge variant={
                              license.status === 'active' ? 'success' :
                              license.status === 'deactivated' ? 'warning' :
                              license.status === 'expired' ? 'error' :
                              license.status === 'revoked' ? 'error' : 'secondary'
                            }>
                              {license.status}
                            </Badge>
                          </div>
                          <p className="text-sm text-slate-500 font-mono mt-1">
                            {license.licenseKey}
                          </p>
                          {license.duration && (
                            <p className="text-xs text-slate-400 mt-1">
                              Duration: {license.duration} days
                            </p>
                          )}
                        </div>
                        <div className="text-right text-sm text-slate-500">
                          <p>Activated: {license.activatedAt ? new Date(license.activatedAt).toLocaleDateString() : '-'}</p>
                          {license.expiresAt && (
                            <p>Expires: {new Date(license.expiresAt).toLocaleDateString()}</p>
                          )}
                          {license.deactivatedAt && (
                            <p className="text-orange-500">Deactivated: {new Date(license.deactivatedAt).toLocaleDateString()}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </Card>
              )}
            </div>
          )}

          {activeTab === 'backup' && canManageBackups && (
            <BackupSettings onShowPlans={() => setActiveTab('license')} />
          )}

          {activeTab === 'notifications' && (
            <Card title="Notification Preferences" subtitle="Manage your alert settings">
              <div className="space-y-6">
                {/* Browser Permission */}
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">Browser Notifications</h3>
                  <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-slate-900 dark:text-white">
                          Permission Status: <span className={`font-semibold ${notificationPermission === 'granted' ? 'text-green-600' : 'text-red-600'}`}>
                            {notificationPermission.charAt(0).toUpperCase() + notificationPermission.slice(1)}
                          </span>
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                          {notificationPermission === 'granted' ? 'You will receive browser notifications' : 'Click to enable browser notifications'}
                        </p>
                      </div>
                      {notificationPermission !== 'granted' && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={async () => {
                            const granted = await requestNotificationPermission();
                            setNotificationPermission(granted ? 'granted' : 'denied');
                            if (granted) {
                              toast.success('Notifications enabled successfully');
                            }
                          }}
                        >
                          Enable
                        </Button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Master Toggle */}
                <div className="flex items-center justify-between py-3 border-b border-slate-200 dark:border-slate-700">
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white">Enable All Notifications</p>
                    <p className="text-sm text-slate-600 dark:text-slate-400">Master switch for all notification types</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={notificationSettings.enabled}
                      onChange={(e) => {
                        const newSettings = { ...notificationSettings, enabled: e.target.checked };
                        setNotificationSettings(newSettings);
                        updateNotificationSettings(newSettings);
                        toast.success(e.target.checked ? 'Notifications enabled' : 'Notifications disabled');
                      }}
                    />
                    <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-blue-600"></div>
                  </label>
                </div>

                {/* Stock Alerts */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Stock Alerts</h3>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        className="sr-only peer"
                        checked={notificationSettings.stockAlerts.enabled}
                        onChange={(e) => {
                          const newSettings = {
                            ...notificationSettings,
                            stockAlerts: { ...notificationSettings.stockAlerts, enabled: e.target.checked }
                          };
                          setNotificationSettings(newSettings);
                          updateNotificationSettings(newSettings);
                        }}
                      />
                      <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-blue-600"></div>
                    </label>
                  </div>
                  <div className="ml-4 space-y-3">
                    <div>
                      <label className="text-sm text-slate-700 dark:text-slate-300">
                        Critical Threshold (% of reorder level)
                      </label>
                      <Input
                        type="number"
                        min="0"
                        max="100"
                        value={notificationSettings.stockAlerts.criticalThreshold}
                        onChange={(e) => {
                          const newSettings = {
                            ...notificationSettings,
                            stockAlerts: { ...notificationSettings.stockAlerts, criticalThreshold: parseInt(e.target.value) }
                          };
                          setNotificationSettings(newSettings);
                          updateNotificationSettings(newSettings);
                        }}
                      />
                      <p className="text-xs text-slate-500 mt-1">Alert when stock falls below this % of reorder level</p>
                    </div>
                  </div>
                </div>

                {/* Expiry Alerts */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Expiry Alerts</h3>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        className="sr-only peer"
                        checked={notificationSettings.expiryAlerts.enabled}
                        onChange={(e) => {
                          const newSettings = {
                            ...notificationSettings,
                            expiryAlerts: { ...notificationSettings.expiryAlerts, enabled: e.target.checked }
                          };
                          setNotificationSettings(newSettings);
                          updateNotificationSettings(newSettings);
                        }}
                      />
                      <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-blue-600"></div>
                    </label>
                  </div>
                  <div className="ml-4 space-y-3">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-sm text-slate-700 dark:text-slate-300">Warning (days)</label>
                        <Input
                          type="number"
                          min="1"
                          value={notificationSettings.expiryAlerts.warningDays}
                          onChange={(e) => {
                            const newSettings = {
                              ...notificationSettings,
                              expiryAlerts: { ...notificationSettings.expiryAlerts, warningDays: parseInt(e.target.value) }
                            };
                            setNotificationSettings(newSettings);
                            updateNotificationSettings(newSettings);
                          }}
                        />
                      </div>
                      <div>
                        <label className="text-sm text-slate-700 dark:text-slate-300">Critical (days)</label>
                        <Input
                          type="number"
                          min="1"
                          value={notificationSettings.expiryAlerts.criticalDays}
                          onChange={(e) => {
                            const newSettings = {
                              ...notificationSettings,
                              expiryAlerts: { ...notificationSettings.expiryAlerts, criticalDays: parseInt(e.target.value) }
                            };
                            setNotificationSettings(newSettings);
                            updateNotificationSettings(newSettings);
                          }}
                        />
                      </div>
                    </div>
                    <p className="text-xs text-slate-500">Alert before products expire</p>
                  </div>
                </div>

                {/* Cash Session Alerts */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Cash Session Alerts</h3>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        className="sr-only peer"
                        checked={notificationSettings.cashSessionAlerts.enabled}
                        onChange={(e) => {
                          const newSettings = {
                            ...notificationSettings,
                            cashSessionAlerts: { ...notificationSettings.cashSessionAlerts, enabled: e.target.checked }
                          };
                          setNotificationSettings(newSettings);
                          updateNotificationSettings(newSettings);
                        }}
                      />
                      <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-blue-600"></div>
                    </label>
                  </div>
                  <div className="ml-4 space-y-3">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-sm text-slate-700 dark:text-slate-300">Long Session (hours)</label>
                        <Input
                          type="number"
                          min="1"
                          value={notificationSettings.cashSessionAlerts.longSessionHours}
                          onChange={(e) => {
                            const newSettings = {
                              ...notificationSettings,
                              cashSessionAlerts: { ...notificationSettings.cashSessionAlerts, longSessionHours: parseInt(e.target.value) }
                            };
                            setNotificationSettings(newSettings);
                            updateNotificationSettings(newSettings);
                          }}
                        />
                      </div>
                      <div>
                        <label className="text-sm text-slate-700 dark:text-slate-300">Critical (hours)</label>
                        <Input
                          type="number"
                          min="1"
                          value={notificationSettings.cashSessionAlerts.criticalSessionHours}
                          onChange={(e) => {
                            const newSettings = {
                              ...notificationSettings,
                              cashSessionAlerts: { ...notificationSettings.cashSessionAlerts, criticalSessionHours: parseInt(e.target.value) }
                            };
                            setNotificationSettings(newSettings);
                            updateNotificationSettings(newSettings);
                          }}
                        />
                      </div>
                    </div>
                    <p className="text-xs text-slate-500">Alert when cash session is open too long</p>
                  </div>
                </div>

                {/* Action Confirmations */}
                <div className="flex items-center justify-between py-3 border-t border-slate-200 dark:border-slate-700">
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white">Action Confirmations</p>
                    <p className="text-sm text-slate-600 dark:text-slate-400">Show notifications for successful actions</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={notificationSettings.actionConfirmations.enabled}
                      onChange={(e) => {
                        const newSettings = {
                          ...notificationSettings,
                          actionConfirmations: { ...notificationSettings.actionConfirmations, enabled: e.target.checked }
                        };
                        setNotificationSettings(newSettings);
                        updateNotificationSettings(newSettings);
                      }}
                    />
                    <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-blue-600"></div>
                  </label>
                </div>

                <Alert
                  type="info"
                  message="Notification checks run automatically every hour. You can also manually trigger checks from the notification icon in the header."
                />
              </div>
            </Card>
          )}

          {/* Printer Settings Tab (Desktop Only) */}
          {activeTab === 'printer' && isDesktopApp && (
            <Card>
              <div className="flex items-center space-x-3 mb-6">
                <div className="w-10 h-10 bg-indigo-100 dark:bg-indigo-900 rounded-lg flex items-center justify-center">
                  <Printer className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                </div>
                <div>
                  <h2 className="text-xl font-semibold text-slate-900 dark:text-white">
                    Receipt Printer Settings
                  </h2>
                  <p className="text-sm text-slate-500">
                    Configure your thermal receipt printer for direct printing
                  </p>
                </div>
              </div>

              <div className="space-y-6">
                {/* Printer Selection */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Default Receipt Printer
                    </h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={loadPrinters}
                      disabled={loadingPrinters}
                    >
                      <RefreshCw className={`w-4 h-4 mr-1 ${loadingPrinters ? 'animate-spin' : ''}`} />
                      Refresh
                    </Button>
                  </div>

                  {loadingPrinters ? (
                    <div className="flex items-center space-x-2 py-4">
                      <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                      <span className="text-sm text-slate-500">Loading printers...</span>
                    </div>
                  ) : printers.length === 0 ? (
                    <Alert
                      type="warning"
                      message="No printers found. Make sure your printer is connected and drivers are installed."
                    />
                  ) : (
                    <div className="space-y-2">
                      {printers.map((printer) => (
                        <label
                          key={printer.name}
                          className={`flex items-center p-3 border rounded-lg cursor-pointer transition-colors ${
                            selectedPrinter === printer.name
                              ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                              : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                          }`}
                        >
                          <input
                            type="radio"
                            name="printer"
                            value={printer.name}
                            checked={selectedPrinter === printer.name}
                            onChange={(e) => setSelectedPrinter(e.target.value)}
                            className="w-4 h-4 text-blue-600"
                          />
                          <div className="ml-3 flex-1">
                            <div className="flex items-center">
                              <span className="font-medium text-slate-900 dark:text-white">
                                {printer.displayName}
                              </span>
                              {printer.isDefault && (
                                <Badge className="ml-2" variant="info">System Default</Badge>
                              )}
                            </div>
                            {printer.description && (
                              <span className="text-sm text-slate-500">{printer.description}</span>
                            )}
                          </div>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                <div className="max-w-xs">
                  <Select
                    label="Receipt Paper Width"
                    value={paperWidth}
                    onChange={(e) => setPaperWidth(Number(e.target.value))}
                    options={RECEIPT_PAPER_WIDTHS.map((width) => ({ value: width, label: `${width} mm` }))}
                  />
                </div>

                {/* Test Print & Save */}
                <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-slate-700">
                  <Button
                    variant="secondary"
                    onClick={testPrint}
                    disabled={!selectedPrinter || printerTestStatus === 'testing'}
                  >
                    {printerTestStatus === 'testing' ? (
                      <>
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                        Printing...
                      </>
                    ) : printerTestStatus === 'success' ? (
                      <>
                        <CheckCircle className="w-4 h-4 mr-2 text-green-600" />
                        Test Sent
                      </>
                    ) : printerTestStatus === 'error' ? (
                      <>
                        <AlertCircle className="w-4 h-4 mr-2 text-red-600" />
                        Failed
                      </>
                    ) : (
                      <>
                        <Printer className="w-4 h-4 mr-2" />
                        Test Print
                      </>
                    )}
                  </Button>

                  <Button
                    variant="primary"
                    icon={Save}
                    onClick={savePrinterSettings}
                    disabled={!selectedPrinter}
                  >
                    Save Printer Settings
                  </Button>
                </div>

                <Alert
                  type="info"
                  message="Receipts print silently to this printer at the chosen paper width (80 mm or 58 mm thermal rolls). Without a saved printer, Print Receipt opens the print dialog."
                />
              </div>
            </Card>
          )}
        </div>
      </div>

      {/* Deactivate License Modal */}
      <Modal
        isOpen={showDeactivateConfirm}
        onClose={() => setShowDeactivateConfirm(false)}
        title="Deactivate License"
        size="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 bg-amber-100 rounded-full flex items-center justify-center flex-shrink-0">
              <AlertCircle className="w-5 h-5 text-amber-600" />
            </div>
            <div>
              <p className="text-slate-700 dark:text-slate-300">
                Are you sure you want to deactivate your license?
              </p>
              <p className="text-sm text-slate-500 mt-1">
                This PC will go back to the free {planTitle(currentFreePlan().name)}, and the features that plan doesn&apos;t include will be switched off.
              </p>
            </div>
          </div>
          <div className="flex justify-end space-x-3">
            <Button
              variant="secondary"
              onClick={() => setShowDeactivateConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleDeactivateLicense}
            >
              Deactivate
            </Button>
          </div>
        </div>
      </Modal>

    </div>
  );
};