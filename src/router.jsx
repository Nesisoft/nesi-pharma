import React from 'react';
import { createHashRouter, Navigate } from 'react-router-dom';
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

// Protected Route wrapper
const ProtectedRoute = ({ children }) => {
  const token = localStorage.getItem('auth_token');
  
  if (!token) {
    return <Navigate to="/login" replace />;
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
        <Customers />
      </ProtectedRoute>
    ),
  },
  {
    path: '/prescriptions',
    element: (
      <ProtectedRoute>
        <Prescriptions />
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
        <Suppliers />
      </ProtectedRoute>
    ),
  },
  {
    path: '/purchase-orders',
    element: (
      <ProtectedRoute>
        <PurchaseOrders />
      </ProtectedRoute>
    ),
  },
  {
    path: '/goods-receiving',
    element: (
      <ProtectedRoute>
        <GoodsReceiving />
      </ProtectedRoute>
    ),
  },
  {
    path: '/supplier-invoices',
    element: (
      <ProtectedRoute>
        <SupplierInvoices />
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