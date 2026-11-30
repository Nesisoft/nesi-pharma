import React from 'react';
import { formatCurrency, formatReceiptDate, receiptView, receiptLogoSrc } from '@/services/receipt';

export const Receipt = ({ receiptData, showPrintStyles = false }) => {
  if (!receiptData) return null;

  const { settings, sale } = receiptData;
  const { date, time } = formatReceiptDate(sale.sale_date);

  // The same figures as the printed and text receipts
  const view = receiptView(sale);
  const hasRefunds = view.hasRefunds;
  const money = (amount) => formatCurrency(amount, settings.currency);

  return (
    <div
      id="receipt-content"
      className={`bg-white ${showPrintStyles ? 'font-mono text-xs' : 'font-mono text-sm'}`}
      style={{ maxWidth: '300px', margin: '0 auto' }}
    >
      {/* Header */}
      <div className="text-center border-b border-dashed border-slate-400 pb-3 mb-3">
        {/* The pharmacy's logo (Settings > System), in the PDF too */}
        {receiptLogoSrc(settings) && (
          <img src={receiptLogoSrc(settings)} alt="" className="mx-auto mb-2 max-h-16 max-w-[60%] object-contain" data-testid="receipt-logo" />
        )}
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
          <span className="text-amber-700 font-medium text-xs">REFUND GIVEN - see below</span>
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

      {/* Items: what was sold, any line discount, and what came back */}
      <div className="space-y-2 mb-3">
        {view.lines.map((line, index) => (
          <div key={index} className="border-b border-dotted border-slate-200 pb-2">
            <div className="font-medium text-slate-900">{line.name}</div>
            {line.genericName && (
              <div className="text-xs text-slate-500">{line.genericName}</div>
            )}
            <div className="flex justify-between text-xs text-slate-600">
              <span>
                {line.quantity} x {money(line.unitPrice)}
              </span>
              <span className="font-medium text-slate-900">{money(line.gross)}</span>
            </div>
            {line.lineDiscount > 0 && (
              <div className="flex justify-between text-xs text-green-600">
                <span>Discount</span>
                <span>-{money(line.lineDiscount)}</span>
              </div>
            )}
            {line.returned > 0 && (
              <div className="flex justify-between text-xs text-amber-600 mt-1">
                <span>{line.returned} returned</span>
                <span>-{money(line.refunded)}</span>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Totals */}
      <div className="border-t border-dashed border-slate-400 pt-3 space-y-1">
        <div className="flex justify-between">
          <span>Subtotal:</span>
          <span>{money(view.subtotal)}</span>
        </div>
        {view.discounts > 0 && (
          <div className="flex justify-between text-green-600">
            <span>Discount:</span>
            <span>-{money(view.discounts)}</span>
          </div>
        )}
        {view.tax > 0 && (
          <div className="flex justify-between">
            <span>Tax ({settings.taxRate}%):</span>
            <span>{money(view.tax)}</span>
          </div>
        )}
        <div className="flex justify-between font-bold text-base border-t-2 border-slate-800 pt-2 mt-2">
          <span>TOTAL:</span>
          <span data-testid="receipt-total">{money(view.total)}</span>
        </div>
        {hasRefunds && (
          <>
            <div className="flex justify-between text-red-600">
              <span>Refunds:</span>
              <span>-{money(view.refunds)}</span>
            </div>
            <div className="flex justify-between font-bold text-base">
              <span>NET TOTAL:</span>
              <span data-testid="receipt-net">{money(view.net)}</span>
            </div>
          </>
        )}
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
