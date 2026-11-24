import React from 'react';
import { Package, AlertTriangle, Calendar } from 'lucide-react';
import { Badge } from '@/components/common';
import { STOCK_STATUS, STOCK_STATUS_LABELS, stockStatus } from '@/services/lowStockAlerts';
import { formatCurrency } from '@/utils/money';

const STATUS_VARIANTS = {
  [STOCK_STATUS.OUT_OF_STOCK]: 'danger',
  [STOCK_STATUS.CRITICAL]: 'danger',
  [STOCK_STATUS.LOW]: 'warning',
  [STOCK_STATUS.OK]: 'success',
};

export const MedicineCard = ({ medicine, onClick }) => {
  // medicine.stock is the product's sellable stock; the same rule as the
  // reports and alerts (a reorder level of 0 is kept, not replaced by 10)
  const level = stockStatus(medicine.stock || 0, medicine.reorder_level);
  const status = { variant: STATUS_VARIANTS[level], label: STOCK_STATUS_LABELS[level] };
  
  const isExpiringSoon = (expiryDate) => {
    if (!expiryDate) return false;
    const today = new Date();
    const expiry = new Date(expiryDate);
    const daysUntilExpiry = Math.ceil((expiry - today) / (1000 * 60 * 60 * 24));
    return daysUntilExpiry <= 90 && daysUntilExpiry > 0;
  };
  
  return (
    <div
      onClick={onClick}
      className="bg-white rounded-lg border border-slate-200 p-4 hover:shadow-md transition-shadow cursor-pointer"
    >
      <div className="flex items-start justify-between mb-3">
        <div className="flex-1">
          <h3 className="font-semibold text-slate-900 mb-1">{medicine.name}</h3>
          {medicine.generic_name && (
            <p className="text-sm text-slate-500">{medicine.generic_name}</p>
          )}
        </div>
        <Badge variant={status.variant}>{status.label}</Badge>
      </div>
      
      <div className="space-y-2">
        <div className="flex items-center text-sm text-slate-600">
          <Package className="w-4 h-4 mr-2" />
          <span>Stock: {medicine.stock || 0} {medicine.unit_of_measure || 'units'}</span>
        </div>
        
        {medicine.price && (
          <div className="flex items-center justify-between">
            <span className="text-sm text-slate-600">Price:</span>
            <span className="font-semibold text-blue-600">{formatCurrency(medicine.price)}</span>
          </div>
        )}
        
        {medicine.earliest_expiry && isExpiringSoon(medicine.earliest_expiry) && (
          <div className="flex items-center text-sm text-orange-600 bg-orange-50 p-2 rounded">
            <AlertTriangle className="w-4 h-4 mr-2" />
            <span>Expires: {new Date(medicine.earliest_expiry).toLocaleDateString()}</span>
          </div>
        )}
      </div>
    </div>
  );
};