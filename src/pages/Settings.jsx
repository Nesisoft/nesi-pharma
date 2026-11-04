import React, { useState, useEffect, useRef } from 'react';
import { Card, Input, Button, Select, Alert, Badge, Modal } from '@/components/common';
import { Save, Building, User, Shield, Database, Bell, Palette, HardDrive, Cloud, Download, Upload, Trash2, RefreshCw, CheckCircle, AlertCircle, Loader2, LogOut, Key, Crown, Zap, Star, Check, X, Clock, Play, Pause, History, Lock, ChevronDown, ChevronRight, Package, Users, FileText, Barcode, ClipboardList, ShoppingCart, DollarSign, TrendingUp, PieChart, BarChart3, Calendar, Truck, Receipt, Layers, Printer } from 'lucide-react';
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
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { FEATURES, TIER_FEATURES, updateFeatureConfig, getFeatureConfig } from '@/config/features';
import {
  isGoogleConfigured,
  initializeGoogleApi,
  isGoogleSignedIn,
  signOutGoogle,
  createLocalBackup,
  restoreFromLocalBackup,
  uploadToGoogleDrive,
  listGoogleDriveBackups,
  restoreFromGoogleDrive,
  deleteGoogleDriveBackup,
  getBackupStats,
  getBackupSchedule,
  updateBackupSchedule,
  startBackupScheduler,
  stopBackupScheduler,
  getSchedulerStatus,
  getBackupHistory,
  SCHEDULE_TYPES,
} from '@/services/backup';
import {
  getCurrentLicense,
  activateLicense,
  deactivateLicense,
  getAllTiersSync,
  getLicenseHistory,
  verifyLicenseKey,
  checkServerConnection,
} from '@/services/license';
import {
  getNotificationSettings,
  updateNotificationSettings,
  requestNotificationPermission,
} from '@/services/notifications';
import toast from 'react-hot-toast';

export const Settings = () => {
  const { user, organizationId } = useAuth();
  const { hasBackupRestore, hasCashReconciliation, hasNotifications } = useFeatures();
  const [activeTab, setActiveTab] = useState('pharmacy');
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
  const [systemSettings, setSystemSettings] = useState({
    currency: 'GHS',
    tax_rate: '0.00',
    low_stock_threshold: '10',
    expiry_alert_days: '90',
    receipt_header: '',
    receipt_footer: '',
    require_cash_session: false,
  });

  // Feature Settings
  const [features, setFeatures] = useState({});
  const [currentTier, setCurrentTier] = useState('basic');

  // Backup Settings
  const [backupStats, setBackupStats] = useState(null);
  const [googleSignedIn, setGoogleSignedIn] = useState(false);
  const [googleInitialized, setGoogleInitialized] = useState(false);
  const [googleInitializing, setGoogleInitializing] = useState(false);
  const [driveBackups, setDriveBackups] = useState([]);
  const [loadingDriveBackups, setLoadingDriveBackups] = useState(false);
  const [backupInProgress, setBackupInProgress] = useState(false);
  const [restoreInProgress, setRestoreInProgress] = useState(false);
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);
  const [selectedBackup, setSelectedBackup] = useState(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [backupToDelete, setBackupToDelete] = useState(null);
  const fileInputRef = useRef(null);

  // Backup Scheduler State
  const [backupSchedule, setBackupSchedule] = useState({
    enabled: false,
    schedule_type: 'daily',
    last_run: null,
    next_run: null,
  });
  const [schedulerStatus, setSchedulerStatus] = useState({ running: false });
  const [backupHistory, setBackupHistory] = useState([]);
  const [loadingScheduler, setLoadingScheduler] = useState(false);

  // License Settings
  const [licenseInfo, setLicenseInfo] = useState(null);
  const [licenseKey, setLicenseKey] = useState('');
  const [licenseHistory, setLicenseHistory] = useState([]);
  const [activatingLicense, setActivatingLicense] = useState(false);
  const [verifyingLicense, setVerifyingLicense] = useState(false);
  const [licenseVerification, setLicenseVerification] = useState(null);
  const [showDeactivateConfirm, setShowDeactivateConfirm] = useState(false);
  const [serverConnected, setServerConnected] = useState(null);
  const allTiers = getAllTiersSync();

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
        setCurrentTier(org.subscription_tier || 'basic');
      }

      // Load system settings from API
      const settingsResponse = await api.get('/system-settings');
      if (settingsResponse.success && settingsResponse.data) {
        const settingsObj = {};
        settingsResponse.data.forEach(s => {
          settingsObj[s.setting_key] = s.setting_value;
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

  const handleFeatureToggle = (featureKey) => {
    setFeatures({ ...features, [featureKey]: !features[featureKey] });
  };

  const savePharmacySettings = async () => {
    setLoading(true);
    try {
      await api.put('/organizations/current', pharmacyData);
      toast.success('Pharmacy settings saved successfully');
    } catch (error) {
      console.error('Error saving pharmacy settings:', error);
      toast.error('Failed to save settings');
    } finally {
      setLoading(false);
    }
  };

  const saveSystemSettings = async () => {
    setLoading(true);
    try {
      // Save all settings via API
      for (const [key, value] of Object.entries(systemSettings)) {
        await api.post('/system-settings', {
          setting_key: key,
          setting_value: typeof value === 'boolean' ? String(value) : value,
          setting_type: typeof value === 'boolean' ? 'boolean' : 'string',
        });
      }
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
      await updateFeatureConfig(organizationId, features);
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

  // Backup Functions
  const loadBackupStats = async () => {
    try {
      const stats = await getBackupStats();
      setBackupStats(stats);
    } catch (error) {
      console.error('Error loading backup stats:', error);
    }
  };

  const handleInitializeGoogle = async () => {
    setGoogleInitializing(true);
    try {
      await initializeGoogleApi();
      setGoogleInitialized(true);
      setGoogleSignedIn(isGoogleSignedIn());
      if (isGoogleSignedIn()) {
        loadDriveBackups();
      }
      toast.success('Google Drive connected successfully');
    } catch (error) {
      console.error('Error initializing Google API:', error);
      toast.error(error.message || 'Failed to connect to Google Drive');
    } finally {
      setGoogleInitializing(false);
    }
  };

  const handleGoogleSignOut = () => {
    signOutGoogle();
    setGoogleSignedIn(false);
    setDriveBackups([]);
    toast.success('Signed out from Google Drive');
  };

  const loadDriveBackups = async () => {
    setLoadingDriveBackups(true);
    try {
      const backups = await listGoogleDriveBackups();
      setDriveBackups(backups);
    } catch (error) {
      console.error('Error loading Drive backups:', error);
      toast.error('Failed to load backups from Google Drive');
    } finally {
      setLoadingDriveBackups(false);
    }
  };

  const handleLocalBackup = async () => {
    setBackupInProgress(true);
    try {
      const result = await createLocalBackup();
      toast.success(`Backup created: ${result.filename}`);
    } catch (error) {
      console.error('Error creating local backup:', error);
      toast.error('Failed to create backup');
    } finally {
      setBackupInProgress(false);
    }
  };

  const handleLocalRestore = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setRestoreInProgress(true);
    try {
      const result = await restoreFromLocalBackup(file);
      toast.success(`Restored ${result.tables} tables successfully. Please refresh the page.`);
    } catch (error) {
      console.error('Error restoring backup:', error);
      toast.error(error.message || 'Failed to restore backup');
    } finally {
      setRestoreInProgress(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDriveBackup = async () => {
    setBackupInProgress(true);
    try {
      const result = await uploadToGoogleDrive();
      toast.success(`Backup uploaded: ${result.filename}`);
      loadDriveBackups();
    } catch (error) {
      console.error('Error uploading to Drive:', error);
      toast.error('Failed to upload backup to Google Drive');
    } finally {
      setBackupInProgress(false);
    }
  };

  const handleDriveRestore = async () => {
    if (!selectedBackup) return;

    setRestoreInProgress(true);
    setShowRestoreConfirm(false);
    try {
      const result = await restoreFromGoogleDrive(selectedBackup.id);
      toast.success(`Restored ${result.tables} tables successfully. Please refresh the page.`);
    } catch (error) {
      console.error('Error restoring from Drive:', error);
      toast.error('Failed to restore backup from Google Drive');
    } finally {
      setRestoreInProgress(false);
      setSelectedBackup(null);
    }
  };

  const handleDeleteDriveBackup = async () => {
    if (!backupToDelete) return;

    try {
      await deleteGoogleDriveBackup(backupToDelete.id);
      toast.success('Backup deleted');
      setDriveBackups(prev => prev.filter(b => b.id !== backupToDelete.id));
    } catch (error) {
      console.error('Error deleting backup:', error);
      toast.error('Failed to delete backup');
    } finally {
      setShowDeleteConfirm(false);
      setBackupToDelete(null);
    }
  };

  const formatBytes = (bytes) => {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatDate = (dateString) => {
    return new Date(dateString).toLocaleString();
  };

  // Backup Scheduler Functions
  const loadBackupSchedulerInfo = async () => {
    if (!organizationId) return;
    setLoadingScheduler(true);
    try {
      const [schedule, status, history] = await Promise.all([
        getBackupSchedule(organizationId),
        getSchedulerStatus(organizationId),
        getBackupHistory(organizationId, { limit: 10 }),
      ]);
      setBackupSchedule(schedule);
      setSchedulerStatus(status);
      setBackupHistory(history);
    } catch (error) {
      console.error('Error loading scheduler info:', error);
    } finally {
      setLoadingScheduler(false);
    }
  };

  const handleScheduleToggle = async (enabled) => {
    try {
      const updatedSchedule = await updateBackupSchedule(organizationId, {
        ...backupSchedule,
        enabled,
      });
      setBackupSchedule(updatedSchedule);

      if (enabled) {
        startBackupScheduler(organizationId);
        toast.success('Automatic backups enabled');
      } else {
        stopBackupScheduler();
        toast.success('Automatic backups disabled');
      }

      // Reload scheduler status
      const status = await getSchedulerStatus(organizationId);
      setSchedulerStatus(status);
    } catch (error) {
      console.error('Error toggling schedule:', error);
      toast.error('Failed to update backup schedule');
    }
  };

  const handleScheduleTypeChange = async (scheduleType) => {
    try {
      const updatedSchedule = await updateBackupSchedule(organizationId, {
        ...backupSchedule,
        schedule_type: scheduleType,
      });
      setBackupSchedule(updatedSchedule);
      toast.success(`Backup schedule changed to ${scheduleType}`);
    } catch (error) {
      console.error('Error changing schedule type:', error);
      toast.error('Failed to update backup schedule');
    }
  };

  const getScheduleDescription = (type) => {
    switch (type) {
      case 'hourly': return 'Every hour';
      case 'daily': return 'Once per day (at midnight)';
      case 'weekly': return 'Once per week (Sunday at midnight)';
      default: return type;
    }
  };

  const getBackupStatusBadge = (status) => {
    switch (status) {
      case 'success': return <Badge variant="success" size="sm">Success</Badge>;
      case 'failed': return <Badge variant="danger" size="sm">Failed</Badge>;
      case 'in_progress': return <Badge variant="warning" size="sm">In Progress</Badge>;
      default: return <Badge variant="secondary" size="sm">{status}</Badge>;
    }
  };

  // License Functions
  const loadLicenseInfo = async () => {
    try {
      const info = await getCurrentLicense(organizationId);
      setLicenseInfo(info);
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
      toast.success('License deactivated. Reverted to Basic tier. Refreshing app...');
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

  // Expandable feature groups state
  const [expandedGroups, setExpandedGroups] = useState({});

  const toggleGroup = (groupId) => {
    setExpandedGroups(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const tabs = [
    { id: 'pharmacy', label: 'Pharmacy Info', icon: Building },
    { id: 'system', label: 'System', icon: Database },
    { id: 'features', label: 'Features', icon: Palette },
    { id: 'license', label: 'License', icon: Key },
    { id: 'backup', label: 'Backup & Restore', icon: HardDrive },
    // Only show notifications tab if hasNotifications is true (Standard+ tier)
    ...(hasNotifications ? [{ id: 'notifications', label: 'Notifications', icon: Bell }] : []),
    // Only show printer tab in desktop app
    ...(isDesktopApp ? [{ id: 'printer', label: 'Receipt Printer', icon: Printer }] : []),
  ];

  // Comprehensive feature groups for feature comparison
  const featureGroups = [
    {
      id: 'core',
      name: 'Core Features',
      icon: Package,
      description: 'Essential pharmacy management features',
      features: [
        { name: 'Product Management', description: 'Add, edit, and manage products', basic: true, standard: true, professional: true, enterprise: true },
        { name: 'Inventory Tracking', description: 'Track stock levels and movements', basic: true, standard: true, professional: true, enterprise: true },
        { name: 'Point of Sale (POS)', description: 'Process sales transactions', basic: true, standard: true, professional: true, enterprise: true },
        { name: 'Basic Reports', description: 'View sales and inventory summaries', basic: true, standard: true, professional: true, enterprise: true },
        { name: 'User Management', description: 'Create and manage user accounts', basic: true, standard: true, professional: true, enterprise: true },
        { name: 'Stock Adjustments', description: 'Adjust inventory quantities manually', basic: true, standard: true, professional: true, enterprise: true },
      ],
    },
    {
      id: 'sales',
      name: 'Sales & POS',
      icon: ShoppingCart,
      description: 'Enhanced sales and checkout features',
      features: [
        { name: 'Sales Refunds', description: 'Process refunds on sales transactions', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Cart Holding', description: 'Hold and retrieve carts during checkout', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Barcode Scanning', description: 'Scan barcodes for quick product lookup', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Cash Reconciliation', description: 'Track cash drawer and reconcile sessions', basic: false, standard: true, professional: true, enterprise: true },
      ],
    },
    {
      id: 'customers',
      name: 'Customer Management',
      icon: Users,
      description: 'Customer and prescription management',
      features: [
        { name: 'Customer Database', description: 'Store customer information and history', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Prescription Management', description: 'Manage prescriptions and refills', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Customer Purchase History', description: 'View customer transaction history', basic: false, standard: true, professional: true, enterprise: true },
      ],
    },
    {
      id: 'suppliers',
      name: 'Supplier & Procurement',
      icon: Truck,
      description: 'Supplier and purchase order management',
      features: [
        { name: 'Supplier Management', description: 'Manage supplier information', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Purchase Orders', description: 'Create and track purchase orders', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Goods Receiving', description: 'Record and track incoming inventory', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Supplier Invoicing', description: 'Track and manage supplier invoices', basic: false, standard: true, professional: true, enterprise: true },
      ],
    },
    {
      id: 'inventory',
      name: 'Inventory Management',
      icon: Layers,
      description: 'Advanced inventory features',
      features: [
        { name: 'FEFO Recommendations', description: 'First Expiry First Out suggestions', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Expiry Alerts', description: 'Automatic expiry date notifications', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Low Stock Alerts', description: 'Notifications for low inventory levels', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Inventory Reports', description: 'Detailed inventory analysis reports', basic: false, standard: true, professional: true, enterprise: true },
      ],
    },
    {
      id: 'analytics',
      name: 'Analytics & Dashboard',
      icon: BarChart3,
      description: 'Business intelligence and insights',
      features: [
        { name: 'Dashboard Analytics', description: 'Sales trends, profit analysis charts', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Sales Analytics', description: 'Revenue trends, payment methods analysis', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Period Comparison', description: 'Compare performance across time periods', basic: false, standard: true, professional: true, enterprise: true },
      ],
    },
    {
      id: 'reports',
      name: 'Reporting',
      icon: FileText,
      description: 'Comprehensive reporting capabilities',
      features: [
        { name: 'Basic Reports', description: 'Sales summaries and basic reports', basic: true, standard: true, professional: true, enterprise: true },
        { name: 'Advanced Reporting', description: 'Detailed reports, trends, forecasting', basic: false, standard: false, professional: true, enterprise: true },
      ],
    },
    {
      id: 'notifications',
      name: 'Notifications & Alerts',
      icon: Bell,
      description: 'System notifications and alerts',
      features: [
        { name: 'In-App Notifications', description: 'Real-time alerts and notifications', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Browser Notifications', description: 'Desktop push notifications', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Notification Settings', description: 'Customize notification preferences', basic: false, standard: true, professional: true, enterprise: true },
      ],
    },
    {
      id: 'security',
      name: 'Security & Compliance',
      icon: Shield,
      description: 'Security and audit features',
      features: [
        { name: 'Audit Trail', description: 'Track all user actions and changes', basic: false, standard: false, professional: true, enterprise: true },
        { name: 'Multi-User Access', description: 'Multiple user accounts with roles', basic: false, standard: true, professional: true, enterprise: true, note: 'Standard: 3 users, Professional: 10 users, Enterprise: Unlimited' },
      ],
    },
    {
      id: 'backup',
      name: 'Backup & Recovery',
      icon: HardDrive,
      description: 'Data backup and restoration',
      features: [
        { name: 'Local Backup', description: 'Download backup files to your device', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Google Drive Backup', description: 'Sync backups to Google Drive', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Automatic Backups', description: 'Scheduled automatic backup creation', basic: false, standard: true, professional: true, enterprise: true },
        { name: 'Backup History', description: 'View and manage backup history', basic: false, standard: true, professional: true, enterprise: true },
      ],
    },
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
      premium: true,
    },
    {
      key: FEATURES.MODULES.AUDIT_LOG,
      label: 'Audit Logging',
      description: 'Track all user actions for security and compliance',
      premium: true,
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
                    label="Low Stock Threshold"
                    name="low_stock_threshold"
                    type="number"
                    value={systemSettings.low_stock_threshold}
                    onChange={handleSystemChange}
                  />
                  <Input
                    label="Expiry Alert Days"
                    name="expiry_alert_days"
                    type="number"
                    value={systemSettings.expiry_alert_days}
                    onChange={handleSystemChange}
                  />
                </div>

                {/* Cash Session Requirement Toggle - Only for Standard+ tier with Cash Reconciliation */}
                {hasCashReconciliation ? (
                  <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                          Require Cash Session for POS
                        </label>
                        <p className="text-sm text-slate-500 mt-1">
                          When enabled, users must open a cash session before they can process sales in POS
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
                          <Badge variant="secondary" size="sm" className="ml-2">Standard+</Badge>
                        </label>
                        <p className="text-sm text-slate-500 mt-1">
                          This feature requires Cash Reconciliation, available in Standard tier and above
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
                  <Badge variant="primary" className="capitalize">{currentTier}</Badge>
                </span>
              }
            >
              <div className="space-y-4">
                <Alert
                  type="info"
                  message="Enable or disable features based on your pharmacy's needs. Some features require a higher tier subscription."
                />

                {featureList.map((feature) => (
                  <div
                    key={feature.key}
                    className="flex items-start justify-between p-4 border border-slate-200 dark:border-slate-700 rounded-lg hover:border-blue-300 transition-colors"
                  >
                    <div className="flex-1">
                      <div className="flex items-center space-x-2">
                        <h4 className="font-medium text-slate-900 dark:text-white">{feature.label}</h4>
                        {feature.premium && (
                          <Badge variant="warning" size="sm">Premium</Badge>
                        )}
                      </div>
                      <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">{feature.description}</p>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer ml-4">
                      <input
                        type="checkbox"
                        checked={features[feature.key] || false}
                        onChange={() => handleFeatureToggle(feature.key)}
                        disabled={feature.premium && currentTier === 'basic'}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white dark:bg-slate-800 after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600 peer-disabled:opacity-50 peer-disabled:cursor-not-allowed"></div>
                    </label>
                  </div>
                ))}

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
                              {licenseInfo.active ? (
                                <>
                                  <span className="text-green-600 font-medium">Active</span>
                                  {licenseInfo.expiresAt && (
                                    <span className="text-slate-500"> • Expires: {new Date(licenseInfo.expiresAt).toLocaleDateString()}</span>
                                  )}
                                </>
                              ) : (
                                <span className="text-slate-500">Free tier - No license</span>
                              )}
                            </p>
                          </div>
                        </div>
                        {licenseInfo.active && (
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
                            {licenseInfo.limits.users === -1 ? '∞' : licenseInfo.limits.users}
                          </p>
                          <p className="text-sm text-slate-600 dark:text-slate-300">Users</p>
                        </div>
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg text-center">
                          <p className="text-2xl font-bold text-slate-900 dark:text-white">
                            {licenseInfo.limits.branches === -1 ? '∞' : licenseInfo.limits.branches}
                          </p>
                          <p className="text-sm text-slate-600 dark:text-slate-300">Branches</p>
                        </div>
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg text-center">
                          <p className="text-2xl font-bold text-slate-900 dark:text-white">
                            {licenseInfo.limits.products === -1 ? '∞' : licenseInfo.limits.products.toLocaleString()}
                          </p>
                          <p className="text-sm text-slate-600 dark:text-slate-300">Products</p>
                        </div>
                      </div>

                      {licenseInfo.isExpired && (
                        <Alert
                          type="error"
                          message="Your license has expired. Please renew to continue using premium features."
                        />
                      )}
                    </>
                  )}
                </div>
              </Card>

              {/* Activate License */}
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
                            ? licenseVerification.corsError || licenseVerification.offlineValidation
                              ? 'bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800'
                              : 'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800'
                            : 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800'
                        }`}>
                          {licenseVerification.valid ? (
                            <div className="flex items-center space-x-3">
                              <CheckCircle className={`w-5 h-5 ${licenseVerification.corsError || licenseVerification.offlineValidation ? 'text-yellow-600' : 'text-green-600'}`} />
                              <div>
                                <p className={`font-medium ${licenseVerification.corsError || licenseVerification.offlineValidation ? 'text-yellow-800 dark:text-yellow-200' : 'text-green-800 dark:text-green-200'}`}>
                                  {licenseVerification.corsError ? 'License Format Valid (CORS Issue)' :
                                   licenseVerification.offlineValidation ? 'License Format Valid (Offline)' :
                                   'License Valid'}
                                </p>
                                <p className={`text-sm ${licenseVerification.corsError || licenseVerification.offlineValidation ? 'text-yellow-600 dark:text-yellow-300' : 'text-green-600 dark:text-green-300'}`}>
                                  Tier: {licenseVerification.tierName} | Status: {licenseVerification.status || 'Ready to activate'}
                                </p>
                                {(licenseVerification.corsError || licenseVerification.offlineValidation) && (
                                  <p className="text-xs text-yellow-600 dark:text-yellow-400 mt-1">
                                    {licenseVerification.corsError
                                      ? 'Server CORS configuration issue. Please configure your server to allow requests from this origin.'
                                      : 'Server unavailable. Online verification recommended before activation.'}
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

              {/* Available Plans */}
              <Card title="Available Plans" subtitle="Compare features across tiers">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  {allTiers.map((tier) => {
                    const TierIcon = getTierIcon(tier.id);
                    const isCurrentTier = licenseInfo?.tier === tier.id;
                    return (
                      <div
                        key={tier.id}
                        className={`bg-slate-50 dark:bg-slate-800 p-4 rounded-lg border-2 transition-all ${
                          isCurrentTier
                            ? 'border-blue-500 bg-blue-50'
                            : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center space-x-2 mb-3">
                          <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${getTierColor(tier.id)}`}>
                            <TierIcon className="w-4 h-4" />
                          </div>
                          <h4 className="font-semibold text-slate-900 dark:text-white">{tier.name}</h4>
                        </div>
                        <p className="text-sm text-slate-600 dark:text-slate-300 mb-3">{tier.description}</p>
                        <div className="space-y-2">
                          <div className="flex items-center text-sm">
                            <Check className="w-4 h-4 text-green-500 mr-2" />
                            <span>{tier.limits.users === -1 ? 'Unlimited' : tier.limits.users} users</span>
                          </div>
                          <div className="flex items-center text-sm">
                            <Check className="w-4 h-4 text-green-500 mr-2" />
                            <span>{tier.limits.branches === -1 ? 'Unlimited' : tier.limits.branches} branches</span>
                          </div>
                          <div className="flex items-center text-sm">
                            <Check className="w-4 h-4 text-green-500 mr-2" />
                            <span>{tier.limits.products === -1 ? 'Unlimited' : tier.limits.products.toLocaleString()} products</span>
                          </div>
                        </div>
                        {isCurrentTier && (
                          <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700">
                            <Badge variant="primary" size="sm">Current Plan</Badge>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Card>

              {/* Comprehensive Feature Comparison */}
              <Card title="Feature Comparison" subtitle="See all features available in each tier">
                <div className="space-y-2">
                  {/* Header Row */}
                  <div className="hidden md:grid grid-cols-12 gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-700 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <div className="col-span-4">Feature</div>
                    <div className="col-span-2 text-center">Basic</div>
                    <div className="col-span-2 text-center">Standard</div>
                    <div className="col-span-2 text-center">Professional</div>
                    <div className="col-span-2 text-center">Enterprise</div>
                  </div>

                  {featureGroups.map((group) => {
                    const GroupIcon = group.icon;
                    const isExpanded = expandedGroups[group.id];
                    const availableInBasic = group.features.filter(f => f.basic).length;
                    const totalFeatures = group.features.length;

                    return (
                      <div key={group.id} className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                        {/* Group Header */}
                        <button
                          onClick={() => toggleGroup(group.id)}
                          className="w-full flex items-center justify-between px-4 py-3 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                        >
                          <div className="flex items-center space-x-3">
                            <div className="w-8 h-8 bg-blue-100 dark:bg-blue-900 rounded-lg flex items-center justify-center">
                              <GroupIcon className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                            </div>
                            <div className="text-left">
                              <h4 className="font-medium text-slate-900 dark:text-white">{group.name}</h4>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {group.description}
                                <span className="ml-2">
                                  ({availableInBasic}/{totalFeatures} in Basic)
                                </span>
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center space-x-3">
                            {/* Quick availability badges */}
                            <div className="hidden sm:flex items-center space-x-1">
                              {availableInBasic === totalFeatures ? (
                                <Badge variant="success" size="sm">All Included</Badge>
                              ) : availableInBasic > 0 ? (
                                <Badge variant="warning" size="sm">Partial</Badge>
                              ) : (
                                <Badge variant="secondary" size="sm">Standard+</Badge>
                              )}
                            </div>
                            {isExpanded ? (
                              <ChevronDown className="w-5 h-5 text-slate-400" />
                            ) : (
                              <ChevronRight className="w-5 h-5 text-slate-400" />
                            )}
                          </div>
                        </button>

                        {/* Feature Details */}
                        {isExpanded && (
                          <div className="divide-y divide-slate-100 dark:divide-slate-700">
                            {group.features.map((feature, idx) => (
                              <div
                                key={idx}
                                className="grid grid-cols-1 md:grid-cols-12 gap-2 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                              >
                                {/* Feature Name & Description */}
                                <div className="md:col-span-4">
                                  <p className="font-medium text-slate-900 dark:text-white text-sm">{feature.name}</p>
                                  <p className="text-xs text-slate-500 dark:text-slate-400">{feature.description}</p>
                                  {feature.note && (
                                    <p className="text-xs text-blue-600 dark:text-blue-400 mt-1">{feature.note}</p>
                                  )}
                                </div>

                                {/* Tier Availability - Desktop */}
                                <div className="hidden md:contents">
                                  <div className="col-span-2 flex items-center justify-center">
                                    {feature.basic ? (
                                      <Check className="w-5 h-5 text-green-500" />
                                    ) : (
                                      <X className="w-5 h-5 text-slate-300 dark:text-slate-600" />
                                    )}
                                  </div>
                                  <div className="col-span-2 flex items-center justify-center">
                                    {feature.standard ? (
                                      <Check className="w-5 h-5 text-green-500" />
                                    ) : (
                                      <X className="w-5 h-5 text-slate-300 dark:text-slate-600" />
                                    )}
                                  </div>
                                  <div className="col-span-2 flex items-center justify-center">
                                    {feature.professional ? (
                                      <Check className="w-5 h-5 text-green-500" />
                                    ) : (
                                      <X className="w-5 h-5 text-slate-300 dark:text-slate-600" />
                                    )}
                                  </div>
                                  <div className="col-span-2 flex items-center justify-center">
                                    {feature.enterprise ? (
                                      <Check className="w-5 h-5 text-green-500" />
                                    ) : (
                                      <X className="w-5 h-5 text-slate-300 dark:text-slate-600" />
                                    )}
                                  </div>
                                </div>

                                {/* Tier Availability - Mobile */}
                                <div className="md:hidden flex items-center space-x-4 mt-2">
                                  <div className="flex items-center space-x-1">
                                    <span className="text-xs text-slate-500">Basic:</span>
                                    {feature.basic ? (
                                      <Check className="w-4 h-4 text-green-500" />
                                    ) : (
                                      <X className="w-4 h-4 text-slate-300" />
                                    )}
                                  </div>
                                  <div className="flex items-center space-x-1">
                                    <span className="text-xs text-slate-500">Std:</span>
                                    {feature.standard ? (
                                      <Check className="w-4 h-4 text-green-500" />
                                    ) : (
                                      <X className="w-4 h-4 text-slate-300" />
                                    )}
                                  </div>
                                  <div className="flex items-center space-x-1">
                                    <span className="text-xs text-slate-500">Pro:</span>
                                    {feature.professional ? (
                                      <Check className="w-4 h-4 text-green-500" />
                                    ) : (
                                      <X className="w-4 h-4 text-slate-300" />
                                    )}
                                  </div>
                                  <div className="flex items-center space-x-1">
                                    <span className="text-xs text-slate-500">Ent:</span>
                                    {feature.enterprise ? (
                                      <Check className="w-4 h-4 text-green-500" />
                                    ) : (
                                      <X className="w-4 h-4 text-slate-300" />
                                    )}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-700">
                  <Alert
                    type="info"
                    message="Click on each category to expand and see all available features. Green checkmarks indicate the feature is available in that tier."
                  />
                </div>
              </Card>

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

          {activeTab === 'backup' && (
            <div className="space-y-6">
              {!hasBackupRestore ? (
                <Card>
                  <div className="bg-gradient-to-r from-teal-50 to-cyan-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center">
                    <div className="w-16 h-16 bg-teal-100 dark:bg-teal-900 rounded-full flex items-center justify-center mx-auto mb-4">
                      <Lock className="w-8 h-8 text-teal-600 dark:text-teal-400" />
                    </div>
                    <h3 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">
                      Backup & Restore
                    </h3>
                    <p className="text-slate-600 dark:text-slate-300 mb-2">
                      Local backups, Google Drive sync, automatic scheduling, and backup history
                    </p>
                    <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
                      Protect your data with comprehensive backup and restore capabilities available in Standard, Professional, and Enterprise plans.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('license')}
                      className="inline-flex items-center px-6 py-3 bg-teal-600 text-white font-medium rounded-lg hover:bg-teal-700 transition-colors"
                    >
                      Upgrade Your Plan
                    </button>
                  </div>
                </Card>
              ) : (
              <>
              {/* Local Backup Card */}
              <Card title="Local Backup" subtitle="Create and restore backups on your device">
                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                    <div className="flex items-center space-x-4">
                      <div className="w-12 h-12 bg-blue-100 rounded-lg flex items-center justify-center">
                        <HardDrive className="w-6 h-6 text-blue-600" />
                      </div>
                      <div>
                        <h4 className="font-medium text-slate-900 dark:text-white">Download Backup</h4>
                        <p className="text-sm text-slate-600 dark:text-slate-300">Save a complete backup to your device</p>
                      </div>
                    </div>
                    <Button
                      variant="primary"
                      icon={Download}
                      onClick={handleLocalBackup}
                      disabled={backupInProgress}
                    >
                      {backupInProgress ? 'Creating...' : 'Download'}
                    </Button>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                    <div className="flex items-center space-x-4">
                      <div className="w-12 h-12 bg-amber-100 rounded-lg flex items-center justify-center">
                        <Upload className="w-6 h-6 text-amber-600" />
                      </div>
                      <div>
                        <h4 className="font-medium text-slate-900 dark:text-white">Restore Backup</h4>
                        <p className="text-sm text-slate-600 dark:text-slate-300">Restore data from a backup file</p>
                      </div>
                    </div>
                    <div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".json"
                        onChange={handleLocalRestore}
                        className="hidden"
                        id="backup-file-input"
                      />
                      <Button
                        variant="secondary"
                        icon={Upload}
                        onClick={() => fileInputRef.current?.click()}
                        disabled={restoreInProgress}
                      >
                        {restoreInProgress ? 'Restoring...' : 'Choose File'}
                      </Button>
                    </div>
                  </div>

                  <Alert
                    type="warning"
                    message="Restoring a backup will replace all current data. Make sure to create a backup first."
                  />
                </div>
              </Card>

              {/* Automatic Backup Scheduler Card */}
              <Card title="Automatic Backups" subtitle="Schedule automatic local backups">
                <div className="space-y-4">
                  {/* Load Schedule Button */}
                  {!backupSchedule.id && (
                    <Button
                      variant="secondary"
                      icon={loadingScheduler ? Loader2 : RefreshCw}
                      onClick={loadBackupSchedulerInfo}
                      disabled={loadingScheduler}
                    >
                      {loadingScheduler ? 'Loading...' : 'Load Scheduler Settings'}
                    </Button>
                  )}

                  {backupSchedule.id && (
                    <>
                      {/* Enable/Disable Toggle */}
                      <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                        <div className="flex items-center space-x-4">
                          <div className={`w-12 h-12 rounded-lg flex items-center justify-center ${backupSchedule.enabled ? 'bg-green-100' : 'bg-slate-200'}`}>
                            <Clock className={`w-6 h-6 ${backupSchedule.enabled ? 'text-green-600' : 'text-slate-500'}`} />
                          </div>
                          <div>
                            <h4 className="font-medium text-slate-900 dark:text-white">Automatic Backups</h4>
                            <p className="text-sm text-slate-600 dark:text-slate-300">
                              {backupSchedule.enabled ? 'Backups are running automatically' : 'Backups are paused'}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center space-x-3">
                          <Button
                            variant={backupSchedule.enabled ? 'danger' : 'primary'}
                            icon={backupSchedule.enabled ? Pause : Play}
                            onClick={() => handleScheduleToggle(!backupSchedule.enabled)}
                          >
                            {backupSchedule.enabled ? 'Disable' : 'Enable'}
                          </Button>
                        </div>
                      </div>

                      {/* Schedule Type Selection */}
                      <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                        <h4 className="font-medium text-slate-900 dark:text-white mb-3">Backup Frequency</h4>
                        <div className="grid grid-cols-3 gap-3">
                          {Object.values(SCHEDULE_TYPES).map((type) => (
                            <button
                              key={type}
                              onClick={() => handleScheduleTypeChange(type)}
                              className={`p-3 rounded-lg border-2 transition-all ${
                                backupSchedule.schedule_type === type
                                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                                  : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              <p className="font-medium capitalize">{type}</p>
                              <p className="text-xs mt-1 opacity-75">{getScheduleDescription(type)}</p>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Schedule Status */}
                      <div className="grid grid-cols-2 gap-4">
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                          <p className="text-sm text-slate-600 dark:text-slate-300">Last Backup</p>
                          <p className="font-medium text-slate-900 dark:text-white">
                            {backupSchedule.last_run ? formatDate(backupSchedule.last_run) : 'Never'}
                          </p>
                        </div>
                        <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                          <p className="text-sm text-slate-600 dark:text-slate-300">Next Backup</p>
                          <p className="font-medium text-slate-900 dark:text-white">
                            {backupSchedule.enabled && backupSchedule.next_run
                              ? formatDate(backupSchedule.next_run)
                              : 'Not scheduled'}
                          </p>
                        </div>
                      </div>

                      {/* Scheduler Status Badge */}
                      <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                        <span className="text-sm text-slate-600 dark:text-slate-300">Scheduler Status</span>
                        <div className="flex items-center space-x-2">
                          <div className={`w-2 h-2 rounded-full ${schedulerStatus.running ? 'bg-green-500' : 'bg-slate-400'}`} />
                          <span className="text-sm font-medium text-slate-900 dark:text-white">
                            {schedulerStatus.running ? 'Running' : 'Stopped'}
                          </span>
                        </div>
                      </div>
                    </>
                  )}

                  {/* Backup History */}
                  {backupHistory.length > 0 && (
                    <div className="border border-slate-200 dark:border-slate-700 rounded-lg">
                      <div className="flex items-center justify-between p-4 border-b border-slate-200 dark:border-slate-700">
                        <div className="flex items-center space-x-2">
                          <History className="w-4 h-4 text-slate-500" />
                          <h4 className="font-medium text-slate-900 dark:text-white">Backup History</h4>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={RefreshCw}
                          onClick={loadBackupSchedulerInfo}
                          disabled={loadingScheduler}
                        >
                          Refresh
                        </Button>
                      </div>
                      <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700">
                        {backupHistory.map((backup) => (
                          <div key={backup.id} className="flex items-center justify-between p-3 hover:bg-slate-50 dark:hover:bg-slate-800">
                            <div>
                              <p className="font-medium text-sm text-slate-900 dark:text-white">
                                {backup.backup_type === 'local' ? 'Local Backup' : 'Google Drive Backup'}
                              </p>
                              <p className="text-xs text-slate-500">
                                {formatDate(backup.created_at)}
                                {backup.file_size && ` • ${formatBytes(backup.file_size)}`}
                              </p>
                            </div>
                            {getBackupStatusBadge(backup.status)}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <Alert
                    type="info"
                    message="Automatic backups run in the background while the app is open. Backups are saved locally to your downloads folder."
                  />
                </div>
              </Card>

              {/* Google Drive Backup Card */}
              <Card title="Google Drive Backup" subtitle="Sync your backups to Google Drive">
                <div className="space-y-4">
                  {!isGoogleConfigured() ? (
                    <Alert
                      type="info"
                      message="Google Drive integration requires API credentials. Please set VITE_GOOGLE_CLIENT_ID and VITE_GOOGLE_API_KEY in your environment variables."
                    />
                  ) : !googleInitialized ? (
                    <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                      <div className="flex items-center space-x-4">
                        <div className="w-12 h-12 bg-green-100 rounded-lg flex items-center justify-center">
                          <Cloud className="w-6 h-6 text-green-600" />
                        </div>
                        <div>
                          <h4 className="font-medium text-slate-900 dark:text-white">Connect Google Drive</h4>
                          <p className="text-sm text-slate-600 dark:text-slate-300">Sign in to backup to Google Drive</p>
                        </div>
                      </div>
                      <Button
                        variant="primary"
                        icon={googleInitializing ? Loader2 : Cloud}
                        onClick={handleInitializeGoogle}
                        disabled={googleInitializing}
                      >
                        {googleInitializing ? 'Connecting...' : 'Connect'}
                      </Button>
                    </div>
                  ) : (
                    <>
                      {/* Connected Status */}
                      <div className="flex items-center justify-between p-4 bg-green-50 rounded-lg border border-green-200">
                        <div className="flex items-center space-x-3">
                          <CheckCircle className="w-5 h-5 text-green-600" />
                          <span className="font-medium text-green-800">Connected to Google Drive</span>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={LogOut}
                          onClick={handleGoogleSignOut}
                        >
                          Disconnect
                        </Button>
                      </div>

                      {/* Backup to Drive */}
                      <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                        <div className="flex items-center space-x-4">
                          <div className="w-12 h-12 bg-blue-100 rounded-lg flex items-center justify-center">
                            <Upload className="w-6 h-6 text-blue-600" />
                          </div>
                          <div>
                            <h4 className="font-medium text-slate-900 dark:text-white">Backup to Drive</h4>
                            <p className="text-sm text-slate-600 dark:text-slate-300">Upload current data to Google Drive</p>
                          </div>
                        </div>
                        <Button
                          variant="primary"
                          icon={backupInProgress ? Loader2 : Upload}
                          onClick={handleDriveBackup}
                          disabled={backupInProgress}
                        >
                          {backupInProgress ? 'Uploading...' : 'Backup Now'}
                        </Button>
                      </div>

                      {/* Drive Backups List */}
                      <div className="border border-slate-200 dark:border-slate-700 rounded-lg">
                        <div className="flex items-center justify-between p-4 border-b border-slate-200 dark:border-slate-700">
                          <h4 className="font-medium text-slate-900 dark:text-white">Cloud Backups</h4>
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={RefreshCw}
                            onClick={loadDriveBackups}
                            disabled={loadingDriveBackups}
                          >
                            Refresh
                          </Button>
                        </div>
                        <div className="max-h-64 overflow-y-auto">
                          {loadingDriveBackups ? (
                            <div className="p-8 text-center">
                              <Loader2 className="w-6 h-6 text-slate-400 animate-spin mx-auto" />
                              <p className="text-sm text-slate-500 mt-2">Loading backups...</p>
                            </div>
                          ) : driveBackups.length === 0 ? (
                            <div className="p-8 text-center">
                              <Cloud className="w-8 h-8 text-slate-300 mx-auto" />
                              <p className="text-sm text-slate-500 mt-2">No backups found</p>
                            </div>
                          ) : (
                            <div className="divide-y divide-slate-100">
                              {driveBackups.map((backup) => (
                                <div
                                  key={backup.id}
                                  className="flex items-center justify-between p-4 hover:bg-slate-50 dark:bg-slate-800"
                                >
                                  <div>
                                    <p className="font-medium text-slate-900 dark:text-white">{backup.name}</p>
                                    <p className="text-sm text-slate-500">
                                      {formatDate(backup.createdTime)} • {formatBytes(parseInt(backup.size || 0))}
                                    </p>
                                  </div>
                                  <div className="flex items-center space-x-2">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      icon={Download}
                                      onClick={() => {
                                        setSelectedBackup(backup);
                                        setShowRestoreConfirm(true);
                                      }}
                                    >
                                      Restore
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      icon={Trash2}
                                      onClick={() => {
                                        setBackupToDelete(backup);
                                        setShowDeleteConfirm(true);
                                      }}
                                      className="text-red-600 hover:text-red-700 hover:bg-red-50"
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </Card>

              {/* Backup Info Card */}
              <Card title="Database Information" subtitle="Current database statistics">
                <div className="space-y-4">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={RefreshCw}
                    onClick={loadBackupStats}
                  >
                    Load Statistics
                  </Button>

                  {backupStats && (
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mt-4">
                      <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                        <p className="text-sm text-slate-600 dark:text-slate-300">Total Records</p>
                        <p className="text-2xl font-bold text-slate-900 dark:text-white">{backupStats.totalRecords.toLocaleString()}</p>
                      </div>
                      <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                        <p className="text-sm text-slate-600 dark:text-slate-300">Tables</p>
                        <p className="text-2xl font-bold text-slate-900 dark:text-white">{Object.keys(backupStats.tableStats).length}</p>
                      </div>
                      <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                        <p className="text-sm text-slate-600 dark:text-slate-300">Estimated Size</p>
                        <p className="text-2xl font-bold text-slate-900 dark:text-white">{formatBytes(backupStats.estimatedSize)}</p>
                      </div>
                    </div>
                  )}
                </div>
              </Card>
              </>
              )}
            </div>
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

      {/* Restore Confirmation Modal */}
      <Modal
        isOpen={showRestoreConfirm}
        onClose={() => {
          setShowRestoreConfirm(false);
          setSelectedBackup(null);
        }}
        title="Confirm Restore"
        size="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 bg-amber-100 rounded-full flex items-center justify-center flex-shrink-0">
              <AlertCircle className="w-5 h-5 text-amber-600" />
            </div>
            <div>
              <p className="text-slate-700 dark:text-slate-300">
                Are you sure you want to restore from this backup?
              </p>
              {selectedBackup && (
                <p className="text-sm text-slate-500 mt-1">
                  {selectedBackup.name} ({formatDate(selectedBackup.createdTime)})
                </p>
              )}
              <p className="text-sm text-red-600 mt-2">
                This will replace all current data and cannot be undone.
              </p>
            </div>
          </div>
          <div className="flex justify-end space-x-3">
            <Button
              variant="secondary"
              onClick={() => {
                setShowRestoreConfirm(false);
                setSelectedBackup(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleDriveRestore}
              disabled={restoreInProgress}
            >
              {restoreInProgress ? 'Restoring...' : 'Restore'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={showDeleteConfirm}
        onClose={() => {
          setShowDeleteConfirm(false);
          setBackupToDelete(null);
        }}
        title="Delete Backup"
        size="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center flex-shrink-0">
              <Trash2 className="w-5 h-5 text-red-600" />
            </div>
            <div>
              <p className="text-slate-700 dark:text-slate-300">
                Are you sure you want to delete this backup?
              </p>
              {backupToDelete && (
                <p className="text-sm text-slate-500 mt-1">
                  {backupToDelete.name}
                </p>
              )}
              <p className="text-sm text-red-600 mt-2">
                This action cannot be undone.
              </p>
            </div>
          </div>
          <div className="flex justify-end space-x-3">
            <Button
              variant="secondary"
              onClick={() => {
                setShowDeleteConfirm(false);
                setBackupToDelete(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleDeleteDriveBackup}
            >
              Delete
            </Button>
          </div>
        </div>
      </Modal>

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
                Your account will revert to the Basic (free) tier and you'll lose access to premium features.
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