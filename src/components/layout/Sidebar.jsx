import React, { useEffect, useState } from 'react';
import appIcon from '/icon.png';
import {
  LayoutDashboard,
  ShoppingCart,
  Package,
  FileText,
  Users,
  UsersRound,
  BarChart3,
  Settings,
  HelpCircle,
  Pill,
  Receipt,
  Truck,
  Wallet,
  AlertTriangle,
  TrendingDown,
  ClipboardList,
  ShoppingBag,
  PackageCheck,
  FileSpreadsheet,
  History,
  ClipboardCheck,
  Landmark,
  Banknote,
  ShieldAlert,
} from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useFeature } from '@/hooks/useFeature';
import { useAuth } from '@/hooks/useAuth';
import { FEATURES } from '@/config/features';
import { getRoutePermissions } from '@/config/routeAccess';
import { hasTillToClose } from '@/services/cashReconciliation';

export const Sidebar = ({ isOpen }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { hasPermission, user, branchId } = useAuth();

  // Only show pages the user's role (and permission overrides) allow
  const canOpen = (path) => {
    const required = getRoutePermissions(path);
    return !required || hasPermission(...required);
  };
  const { isEnabled: hasCustomers } = useFeature(FEATURES.MODULES.CUSTOMERS);
  const { isEnabled: hasPrescriptions } = useFeature(FEATURES.MODULES.PRESCRIPTIONS);
  const { isEnabled: hasSuppliers } = useFeature(FEATURES.MODULES.SUPPLIERS);
  const { isEnabled: hasCashReconciliation, loading: cashFeatureLoading } = useFeature(FEATURES.MODULES.CASH_RECONCILIATION);
  const { isEnabled: hasExpiryAlerts } = useFeature(FEATURES.MODULES.EXPIRY_ALERTS);
  const { isEnabled: hasLowStockAlerts } = useFeature(FEATURES.MODULES.LOW_STOCK_ALERTS);
  const { isEnabled: hasStockAdjustments } = useFeature(FEATURES.MODULES.STOCK_ADJUSTMENTS);
  const { isEnabled: hasExpenses } = useFeature(FEATURES.MODULES.EXPENSES);
  const { isEnabled: hasPurchaseOrders } = useFeature(FEATURES.MODULES.PURCHASE_ORDERS);
  const { isEnabled: hasGoodsReceiving } = useFeature(FEATURES.MODULES.GOODS_RECEIVING);
  const { isEnabled: hasSupplierInvoicing } = useFeature(FEATURES.MODULES.SUPPLIER_INVOICING);

  // Cash Reconciliation switched off (the plan, licence enforcement or
  // Settings > Features) while a till is open: the page stays in the menu, and
  // lets that till be closed. Checked again as the user moves on while one is
  // open, so the entry goes once it is closed.
  const canUseTill = hasPermission('pos.access');
  const canCloseOthers = hasPermission('cash_sessions.view_all') && hasPermission('cash_sessions.close_others');
  const lookForOpenTill = !cashFeatureLoading && !hasCashReconciliation && Boolean(branchId && user?.id) && (canUseTill || canCloseOthers);
  const [tillLeftOpen, setTillLeftOpen] = useState(false);
  const recheckOn = tillLeftOpen ? location.pathname : null;
  useEffect(() => {
    if (!lookForOpenTill) return undefined;
    let cancelled = false;
    hasTillToClose({ branchId, userId: user.id, canUseTill, canCloseOthers })
      .then((open) => {
        if (!cancelled) setTillLeftOpen(open);
      })
      .catch(() => {
        // The menu stays as it is
      });
    return () => {
      cancelled = true;
    };
  }, [lookForOpenTill, branchId, user?.id, canUseTill, canCloseOthers, recheckOn]);

  const menuItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, path: '/', alwaysShow: true },
    { id: 'pos', label: 'Point of Sale', icon: ShoppingCart, path: '/pos', alwaysShow: true },
    { id: 'sales', label: 'Sales History', icon: Receipt, path: '/sales', alwaysShow: true },
    { id: 'products', label: 'Products', icon: Package, path: '/products', alwaysShow: true },
    { id: 'inventory', label: 'Inventory', icon: FileText, path: '/inventory', alwaysShow: true },
    { id: 'stock-history', label: 'Stock History', icon: History, path: '/stock-history', alwaysShow: true },
    { id: 'stock-take', label: 'Stock Take', icon: ClipboardCheck, path: '/stock-take', alwaysShow: false, feature: hasStockAdjustments },
    { id: 'recalls', label: 'Recalls', icon: ShieldAlert, path: '/recalls', alwaysShow: true },
    { id: 'customers', label: 'Customers', icon: Users, path: '/customers', alwaysShow: false, feature: hasCustomers },
    { id: 'prescriptions', label: 'Prescriptions', icon: Pill, path: '/prescriptions', alwaysShow: false, feature: hasPrescriptions },
    { id: 'reports', label: 'Reports', icon: BarChart3, path: '/reports', alwaysShow: true },
    { id: 'cash', label: 'Cash Reconciliation', icon: Wallet, path: '/cash-reconciliation', alwaysShow: false, feature: hasCashReconciliation || (lookForOpenTill && tillLeftOpen) },
    { id: 'expiry', label: 'Expiry Alerts', icon: AlertTriangle, path: '/expiry-alerts', alwaysShow: false, feature: hasExpiryAlerts },
    { id: 'lowstock', label: 'Low Stock Alerts', icon: TrendingDown, path: '/low-stock-alerts', alwaysShow: false, feature: hasLowStockAlerts },
  ];

  // Procurement section - grouped together for better organization
  const procurementItems = [
    { id: 'suppliers', label: 'Suppliers', icon: Truck, path: '/suppliers', alwaysShow: false, feature: hasSuppliers },
    { id: 'purchase-orders', label: 'Purchase Orders', icon: ShoppingBag, path: '/purchase-orders', alwaysShow: false, feature: hasPurchaseOrders },
    { id: 'goods-receiving', label: 'Goods Receiving', icon: PackageCheck, path: '/goods-receiving', alwaysShow: false, feature: hasGoodsReceiving },
    { id: 'supplier-invoices', label: 'Supplier Invoices', icon: FileSpreadsheet, path: '/supplier-invoices', alwaysShow: false, feature: hasSupplierInvoicing },
    { id: 'accounts-payable', label: 'Accounts Payable', icon: Landmark, path: '/accounts-payable', alwaysShow: false, feature: hasSupplierInvoicing },
    { id: 'expenses', label: 'Expenses', icon: Banknote, path: '/expenses', alwaysShow: false, feature: hasExpenses },
  ];

  const otherItems = [
    { id: 'users', label: 'Users', icon: UsersRound, path: '/users' },
    { id: 'audit', label: 'Audit Trail', icon: ClipboardList, path: '/audit-trail' },
    { id: 'settings', label: 'Settings', icon: Settings, path: '/settings' },
    { id: 'support', label: 'Support', icon: HelpCircle, path: '/support' },
  ];

  const isActive = (path) => {
    if (path === '/') return location.pathname === '/';
    return location.pathname.startsWith(path);
  };

  // Licensed (feature) and allowed for this user's role
  const isVisible = (item) => (item.alwaysShow || item.feature) && canOpen(item.path);

  const renderMenuItems = (items) => {
    return items.filter(isVisible).map((item) => {
      const Icon = item.icon;
      return (
        <button
          key={item.id}
          onClick={() => navigate(item.path)}
          className={`w-full flex items-center px-4 py-3 rounded-lg transition-all duration-200 ${
            isActive(item.path)
              ? 'bg-blue-600 text-white'
              : 'text-slate-300 hover:bg-slate-800'
          } ${isOpen ? '' : 'justify-center'}`}
        >
          <Icon className="w-5 h-5" />
          {isOpen && <span className="ml-3">{item.label}</span>}
        </button>
      );
    });
  };

  const visibleProcurementItems = procurementItems.filter(isVisible);

  return (
    <div className={`bg-slate-900 text-white h-screen fixed left-0 top-0 transition-all duration-300 ${isOpen ? 'w-64' : 'w-20'} z-40 flex flex-col`}>
      <div className="p-6 border-b border-slate-800 flex items-center justify-between flex-shrink-0">
        <div className={`flex items-center ${isOpen ? '' : 'justify-center w-full'}`}>
          <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center overflow-hidden">
            <img src={appIcon} alt="Adurofie PMS" className="w-6 h-6 object-contain" />
          </div>
          {isOpen && <span className="ml-3 text-lg font-bold">Adurofie PMS</span>}
        </div>
      </div>

      <nav className="p-4 overflow-y-auto flex-1">
        <div className="space-y-1">
          <p className={`text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3 ${isOpen ? '' : 'text-center'}`}>
            {isOpen ? 'Main Menu' : '•••'}
          </p>
          {renderMenuItems(menuItems)}
        </div>

        {/* Procurement Section */}
        {visibleProcurementItems.length > 0 && (
          <div className="mt-8 space-y-1">
            <p className={`text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3 ${isOpen ? '' : 'text-center'}`}>
              {isOpen ? 'Procurement' : '•••'}
            </p>
            {renderMenuItems(procurementItems)}
          </div>
        )}

        <div className="mt-8 space-y-1">
          <p className={`text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3 ${isOpen ? '' : 'text-center'}`}>
            {isOpen ? 'Others' : '•••'}
          </p>
          {otherItems
            .filter(item => canOpen(item.path))
            .map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => navigate(item.path)}
                  className={`w-full flex items-center px-4 py-3 rounded-lg transition-all duration-200 ${
                    isActive(item.path)
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:bg-slate-800'
                  } ${isOpen ? '' : 'justify-center'}`}
                >
                  <Icon className="w-5 h-5" />
                  {isOpen && <span className="ml-3">{item.label}</span>}
                </button>
              );
            })}
        </div>
      </nav>
    </div>
  );
};
