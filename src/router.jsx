import React from 'react';
import { createHashRouter, Navigate, useLocation } from 'react-router-dom';
import { Loader2, Users as CustomersIcon, Pill, Truck, ShoppingBag, PackageCheck, FileSpreadsheet } from 'lucide-react';
import { MainLayout } from './components/layout';
import { Dashboard } from './pages/Dashboard';
import { POS } from './pages/POS';
import { Products } from './pages/Products';
import { Inventory } from './pages/Inventory';
import { Sales } from './pages/Sales';
import { Reports } from './pages/Reports';
import { Customers } from './pages/Customers';
import { Prescriptions } from './pages/Prescriptions';
import { Suppliers } from './pages/Suppliers';
import { Users } from './pages/Users';
import { CashReconciliation } from './pages/CashReconciliation';
import { ExpiryAlerts } from './pages/ExpiryAlerts';
import { StockHistory } from './pages/StockHistory';
import { StockTake } from './pages/StockTake';
import { AccountsPayable } from './pages/AccountsPayable';
import { Expenses } from './pages/Expenses';
import { Recalls } from './pages/Recalls';
import { LowStockAlerts } from './pages/LowStockAlerts';
import { AuditTrail } from './pages/AuditTrail';
import { Settings } from './pages/Settings';
import { Support } from './pages/Support';
import { Notifications } from './pages/Notifications';
import { Login } from './pages/Login';
import { TermsOfService } from './pages/TermsOfService';
import { PrivacyPolicy } from './pages/PrivacyPolicy';
import { PurchaseOrders } from './pages/PurchaseOrders';
import { GoodsReceiving } from './pages/GoodsReceiving';
import { SupplierInvoices } from './pages/SupplierInvoices';
import { useAuth } from './hooks/useAuth';
import { getRoutePermissions } from './config/routeAccess';
import { AccessDenied } from './components/AccessDenied';
import { PlanFeaturePage } from './components/common/PlanFeaturePage';
import appIcon from '/icon.png';

// Protected Route wrapper - validates auth state, not just token presence,
// and the permissions the current page needs (see config/routeAccess.js)
const ProtectedRoute = ({ children }) => {
  const { user, loading, hasPermission } = useAuth();
  const location = useLocation();

  // While auth is being verified, show a loading indicator
  if (loading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-50 to-slate-100 flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 bg-blue-600 rounded-xl flex items-center justify-center overflow-hidden mx-auto mb-4">
            <img src={appIcon} alt="Adurofie PMS" className="w-12 h-12 object-contain" />
          </div>
          <div className="flex items-center justify-center space-x-2">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
            <span className="text-slate-600">Verifying session...</span>
          </div>
        </div>
      </div>
    );
  }

  // No valid user (token missing, expired, or invalid) - redirect to login
  if (!user) {
    return <Navigate to="/login" replace />;
  }

  const required = getRoutePermissions(location.pathname);
  if (required && !hasPermission(...required)) {
    return <MainLayout><AccessDenied /></MainLayout>;
  }

  return <MainLayout>{children}</MainLayout>;
};

// Use HashRouter for Electron file:// protocol compatibility
export const router = createHashRouter([
  {
    path: '/login',
    element: <Login />,
  },
  {
    path: '/',
    element: (
      <ProtectedRoute>
        <Dashboard />
      </ProtectedRoute>
    ),
  },
  {
    path: '/pos',
    element: (
      <ProtectedRoute>
        <POS />
      </ProtectedRoute>
    ),
  },
  {
    path: '/products',
    element: (
      <ProtectedRoute>
        <Products />
      </ProtectedRoute>
    ),
  },
  {
    path: '/inventory',
    element: (
      <ProtectedRoute>
        <Inventory />
      </ProtectedRoute>
    ),
  },
  {
    path: '/sales',
    element: (
      <ProtectedRoute>
        <Sales />
      </ProtectedRoute>
    ),
  },
  {
    path: '/settings',
    element: (
      <ProtectedRoute>
        <Settings />
      </ProtectedRoute>
    ),
  },
  {
    path: '/customers',
    element: (
      <ProtectedRoute>
        <PlanFeaturePage feature="customers" icon={CustomersIcon}>
          <Customers />
        </PlanFeaturePage>
      </ProtectedRoute>
    ),
  },
  {
    path: '/prescriptions',
    element: (
      <ProtectedRoute>
        <PlanFeaturePage feature="prescriptions" icon={Pill}>
          <Prescriptions />
        </PlanFeaturePage>
      </ProtectedRoute>
    ),
  },
  {
    path: '/reports',
    element: (
      <ProtectedRoute>
        <Reports />
      </ProtectedRoute>
    ),
  },
  {
    path: '/suppliers',
    element: (
      <ProtectedRoute>
        <PlanFeaturePage feature="suppliers" icon={Truck}>
          <Suppliers />
        </PlanFeaturePage>
      </ProtectedRoute>
    ),
  },
  {
    path: '/purchase-orders',
    element: (
      <ProtectedRoute>
        <PlanFeaturePage feature="purchaseOrders" icon={ShoppingBag}>
          <PurchaseOrders />
        </PlanFeaturePage>
      </ProtectedRoute>
    ),
  },
  {
    path: '/goods-receiving',
    element: (
      <ProtectedRoute>
        <PlanFeaturePage feature="goodsReceiving" icon={PackageCheck}>
          <GoodsReceiving />
        </PlanFeaturePage>
      </ProtectedRoute>
    ),
  },
  {
    path: '/supplier-invoices',
    element: (
      <ProtectedRoute>
        <PlanFeaturePage feature="supplierInvoicing" icon={FileSpreadsheet}>
          <SupplierInvoices />
        </PlanFeaturePage>
      </ProtectedRoute>
    ),
  },
  {
    path: '/users',
    element: (
      <ProtectedRoute>
        <Users />
      </ProtectedRoute>
    ),
  },
  {
    path: '/cash-reconciliation',
    element: (
      <ProtectedRoute>
        <CashReconciliation />
      </ProtectedRoute>
    ),
  },
  {
    path: '/accounts-payable',
    element: (
      <ProtectedRoute>
        <AccountsPayable />
      </ProtectedRoute>
    ),
  },
  {
    path: '/recalls',
    element: (
      <ProtectedRoute>
        <Recalls />
      </ProtectedRoute>
    ),
  },
  {
    path: '/expenses',
    element: (
      <ProtectedRoute>
        <Expenses />
      </ProtectedRoute>
    ),
  },
  {
    path: '/stock-history',
    element: (
      <ProtectedRoute>
        <StockHistory />
      </ProtectedRoute>
    ),
  },
  {
    path: '/stock-take',
    element: (
      <ProtectedRoute>
        <StockTake />
      </ProtectedRoute>
    ),
  },
  {
    path: '/expiry-alerts',
    element: (
      <ProtectedRoute>
        <ExpiryAlerts />
      </ProtectedRoute>
    ),
  },
  {
    path: '/low-stock-alerts',
    element: (
      <ProtectedRoute>
        <LowStockAlerts />
      </ProtectedRoute>
    ),
  },
  {
    path: '/audit-trail',
    element: (
      <ProtectedRoute>
        <AuditTrail />
      </ProtectedRoute>
    ),
  },
  {
    path: '/support',
    element: (
      <ProtectedRoute>
        <Support />
      </ProtectedRoute>
    ),
  },
  {
    path: '/notifications',
    element: (
      <ProtectedRoute>
        <Notifications />
      </ProtectedRoute>
    ),
  },
  {
    path: '/terms-of-service',
    element: <TermsOfService />,
  },
  {
    path: '/privacy-policy',
    element: <PrivacyPolicy />,
  },
]);