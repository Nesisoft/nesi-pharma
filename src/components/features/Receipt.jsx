import React from 'react';
import { formatCurrency, formatReceiptDate } from '@/services/receipt';

export const Receipt = ({ receiptData, showPrintStyles = false }) => {
  if (!receiptData) return null;

  const { settings, sale } = receiptData;
  const { date, time } = formatReceiptDate(sale.sale_date);

  // Use active items (items with remaining quantity after refunds) if available
  const displayItems = sale.activeItems || sale.items;
  // Use net total if available (after refunds)
  const displayTotal = sale.net_total ?? sale.total_amount;
  const hasRefunds = sale.hasRefunds || (sale.refund_total > 0);

  return (
    <div
      id="receipt-content"
      className={`bg-white ${showPrintStyles ? 'font-mono text-xs' : 'font-mono text-sm'}`}
      style={{ maxWidth: '300px', margin: '0 auto' }}
    >
      {/* Header */}
      <div className="text-center border-b border-dashed border-slate-400 pb-3 mb-3">
        <h2 className="text-lg font-bold uppercase">{settings.pharmacyName}</h2>
        {settings.branchName && (
          <p className="text-slate-600 text-xs">{settings.branchName}</p>
        )}
        {settings.address && (
          <p className="text-slate-600 text-xs">{settings.address}</p>
        )}
        {settings.phone && (
          <p className="text-slate-600 text-xs">Tel: {settings.phone}</p>
        )}
        {settings.email && (
          <p className="text-slate-600 text-xs">{settings.email}</p>
        )}
        {settings.taxNumber && (
          <p className="text-slate-600 text-xs">Tax ID: {settings.taxNumber}</p>
        )}
      </div>

      {/* Custom Header Message */}
      {settings.receiptHeader && (
        <div className="text-center text-slate-600 text-xs mb-3">
          {settings.receiptHeader}
        </div>
      )}

      {/* Refund Notice */}
      {hasRefunds && (
        <div className="bg-amber-50 border border-amber-200 rounded p-2 mb-3 text-center">
          <span className="text-amber-700 font-medium text-xs">MODIFIED - Partial Refund Applied</span>
        </div>
      )}

      {/* Receipt Info */}
      <div className="border-b border-dashed border-slate-400 pb-3 mb-3 space-y-1">
        <div className="flex justify-between">
          <span className="text-slate-500">Receipt No:</span>
          <span className="font-medium">{sale.sale_number}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">Date:</span>
          <span>{date}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">Time:</span>
          <span>{time}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">Cashier:</span>
          <span>{sale.cashierName}</span>
        </div>
        {hasRefunds && (
          <div className="flex justify-between text-amber-600">
            <span>Status:</span>
            <span className="font-medium">Partial Refund</span>
          </div>
        )}
      </div>

      {/* Items Header */}
      <div className="flex justify-between font-bold text-xs border-b border-slate-300 pb-1 mb-2">
        <span>ITEM</span>
        <span>AMOUNT</span>
      </div>

      {/* Items - use net quantities and amounts */}
      <div className="space-y-2 mb-3">
        {displayItems.map((item, index) => {
          // Use net values if available (after refunds)
          const qty = item.net_quantity ?? item.quantity;
          const subtotal = item.net_subtotal ?? item.subtotal;

          // Skip fully refunded items
          if (qty <= 0) return null;

          return (
            <div key={index} className="border-b border-dotted border-slate-200 pb-2">
              <div className="font-medium text-slate-900">{item.productName}</div>
              {item.genericName && (
                <div className="text-xs text-slate-500">{item.genericName}</div>
              )}
              <div className="flex justify-between text-xs text-slate-600">
                <span>
                  {qty} x {formatCurrency(item.unit_price, settings.currency)}
                </span>
                <span className="font-medium text-slate-900">
                  {formatCurrency(subtotal, settings.currency)}
                </span>
              </div>
              {/* Show refund indicator if item was partially refunded */}
              {item.hasRefunds && item.quantity_refunded > 0 && (
                <div className="text-xs text-amber-600 mt-1">
                  ({item.quantity_refunded} returned)
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Totals */}
      <div className="border-t border-dashed border-slate-400 pt-3 space-y-1">
        {/* Show original total if there were refunds */}
        {hasRefunds && sale.original_total > 0 && (
          <div className="flex justify-between text-slate-400 line-through">
            <span>Original Total:</span>
            <span>{formatCurrency(sale.original_total, settings.currency)}</span>
          </div>
        )}
        {hasRefunds && sale.refund_total > 0 && (
          <div className="flex justify-between text-red-600">
            <span>Refunds:</span>
            <span>-{formatCurrency(sale.refund_total, settings.currency)}</span>
          </div>
        )}
        {sale.discount_amount > 0 && (
          <div className="flex justify-between text-green-600">
            <span>Discount:</span>
            <span>-{formatCurrency(sale.discount_amount, settings.currency)}</span>
          </div>
        )}
        {sale.tax_amount > 0 && (
          <div className="flex justify-between">
            <span>Tax ({settings.taxRate}%):</span>
            <span>{formatCurrency(sale.tax_amount, settings.currency)}</span>
          </div>
        )}
        <div className="flex justify-between font-bold text-base border-t-2 border-slate-800 pt-2 mt-2">
          <span>{hasRefunds ? 'NET TOTAL:' : 'TOTAL:'}</span>
          <span>{formatCurrency(displayTotal, settings.currency)}</span>
        </div>
      </div>

      {/* Payment Info */}
      <div className="border-t border-dashed border-slate-400 mt-3 pt-3 space-y-1">
        <div className="flex justify-between">
          <span>Payment Method:</span>
          <span className="font-medium">{sale.payment_method}</span>
        </div>
        {sale.payment_method === 'Cash' && !hasRefunds && (
          <>
            <div className="flex justify-between">
              <span>Amount Tendered:</span>
              <span>{formatCurrency(sale.amount_tendered, settings.currency)}</span>
            </div>
            <div className="flex justify-between font-medium text-green-600">
              <span>Change:</span>
              <span>{formatCurrency(sale.change_amount, settings.currency)}</span>
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="text-center mt-4 pt-3 border-t border-dashed border-slate-400">
        {settings.receiptFooter && (
          <p className="italic text-slate-600 mb-2">{settings.receiptFooter}</p>
        )}
        <p className="text-xs text-slate-400 mt-2">
          {new Date().toLocaleDateString()} {new Date().toLocaleTimeString()}
        </p>
        <div className="mt-2 text-2xl tracking-widest" style={{ fontFamily: 'monospace' }}>
          *{sale.sale_number}*
        </div>
      </div>
    </div>
  );
};

export default Receipt;
