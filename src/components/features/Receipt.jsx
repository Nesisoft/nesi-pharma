import React from 'react';
import { formatCurrency, formatReceiptDate } from '@/services/receipt';

export const Receipt = ({ receiptData, showPrintStyles = false }) => {
  if (!receiptData) return null;

  const { settings, sale } = receiptData;
  const { date, time } = formatReceiptDate(sale.sale_date);

  return (
    <div
      id="receipt-content"
      className={`bg-white ${showPrintStyles ? 'font-mono text-xs' : 'font-mono text-sm'}`}
      style={{ maxWidth: '300px', margin: '0 auto' }}
    >
      {/* Header */}
      <div className="text-center border-b border-dashed border-slate-400 pb-3 mb-3">
        <h2 className="text-lg font-bold uppercase">{settings.pharmacyName}</h2>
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
      </div>

      {/* Items Header */}
      <div className="flex justify-between font-bold text-xs border-b border-slate-300 pb-1 mb-2">
        <span>ITEM</span>
        <span>AMOUNT</span>
      </div>

      {/* Items */}
      <div className="space-y-2 mb-3">
        {sale.items.map((item, index) => (
          <div key={index} className="border-b border-dotted border-slate-200 pb-2">
            <div className="font-medium text-slate-900">{item.productName}</div>
            {item.genericName && (
              <div className="text-xs text-slate-500">{item.genericName}</div>
            )}
            <div className="flex justify-between text-xs text-slate-600">
              <span>
                {item.quantity} x {formatCurrency(item.unit_price, settings.currency)}
              </span>
              <span className="font-medium text-slate-900">
                {formatCurrency(item.subtotal, settings.currency)}
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Totals */}
      <div className="border-t border-dashed border-slate-400 pt-3 space-y-1">
        <div className="flex justify-between">
          <span>Subtotal:</span>
          <span>{formatCurrency(sale.subtotal, settings.currency)}</span>
        </div>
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
          <span>TOTAL:</span>
          <span>{formatCurrency(sale.total_amount, settings.currency)}</span>
        </div>
      </div>

      {/* Payment Info */}
      <div className="border-t border-dashed border-slate-400 mt-3 pt-3 space-y-1">
        <div className="flex justify-between">
          <span>Payment Method:</span>
          <span className="font-medium">{sale.payment_method}</span>
        </div>
        {sale.payment_method === 'Cash' && (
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
