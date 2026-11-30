import React from 'react';
import { Trash2, Plus, Minus, Pause, ShoppingCart } from 'lucide-react';
import { Button, Badge } from '@/components/common';
import { getCartTotals, cartLineKey } from '@/utils/cart';
import { formatCurrency } from '@/utils/money';
import { unitOptions } from '@/utils/packSizes';
import { MedicineClassBadge } from './MedicineClassBadge';

export const POSCart = ({
  items,
  onUpdateQuantity,
  onChangePack,
  onRemoveItem,
  onCheckout,
  onHoldCart,
  onViewHeldCarts,
  heldCartsCount = 0,
}) => {
  const { subtotal } = getCartTotals(items);
  const tax = 0; // Ghana typically no VAT on medicines
  const total = subtotal + tax;

  return (
    <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-6 sticky top-24">
      {/* Cart Header with Held Carts Button */}
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Cart</h3>
        {onViewHeldCarts && (
          <button
            onClick={onViewHeldCarts}
            className="relative flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
            title="View held carts"
          >
            <ShoppingCart className="w-4 h-4" />
            <span>Held</span>
            {heldCartsCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[20px] h-5 flex items-center justify-center px-1.5 text-xs font-bold text-white bg-blue-600 rounded-full">
                {heldCartsCount}
              </span>
            )}
          </button>
        )}
      </div>

      {items.length === 0 ? (
        <div className="text-center py-8">
          <ShoppingCart className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
          <p className="text-slate-500 dark:text-slate-400">Cart is empty</p>
          <p className="text-sm text-slate-400 dark:text-slate-500 mt-1">
            Add products to get started
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-3 mb-6 max-h-96 overflow-y-auto">
            {items.map((item, index) => (
              <div
                key={cartLineKey(item.id, item, item.pack?.id) || index}
                className="flex items-start space-x-3 pb-3 border-b border-slate-100 dark:border-slate-700"
              >
                <div className="flex-1">
                  <p className="font-medium text-slate-900 dark:text-white text-sm">
                    {item.name} <MedicineClassBadge product={item} />
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>{formatCurrency(item.price)} each</span>
                    {item.batch_number && (
                      <span className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-700 rounded text-slate-600 dark:text-slate-300">
                        {item.batch_number}
                      </span>
                    )}
                  </div>
                  {/* Sold by the unit or by one of the product's packs (pack sizes, 1.5.0) */}
                  {onChangePack && item.packs?.length > 0 && (
                    <select
                      aria-label={`Unit for ${item.name}`}
                      data-testid="cart-line-unit"
                      value={item.pack?.id || ''}
                      onChange={(e) => onChangePack(index, e.target.value)}
                      className="mt-1 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 px-1.5 py-0.5"
                    >
                      {unitOptions(item).map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => onUpdateQuantity(index, item.quantity - 1)}
                    className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded"
                  >
                    <Minus className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                  </button>
                  <span className="w-8 text-center font-medium text-slate-900 dark:text-white">
                    {item.quantity}
                  </span>
                  <button
                    onClick={() => onUpdateQuantity(index, item.quantity + 1)}
                    className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded"
                  >
                    <Plus className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                  </button>
                </div>

                <button
                  onClick={() => onRemoveItem(index)}
                  className="p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          <div className="space-y-2 mb-6 pt-4 border-t border-slate-200 dark:border-slate-700">
            <div className="flex justify-between text-sm">
              <span className="text-slate-600 dark:text-slate-400">Subtotal</span>
              <span className="font-medium text-slate-900 dark:text-white">
                {formatCurrency(subtotal)}
              </span>
            </div>
            {tax > 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-slate-600 dark:text-slate-400">Tax</span>
                <span className="font-medium text-slate-900 dark:text-white">
                  {formatCurrency(tax)}
                </span>
              </div>
            )}
            <div className="flex justify-between text-lg font-bold pt-2 border-t border-slate-200 dark:border-slate-700">
              <span className="text-slate-900 dark:text-white">Total</span>
              <span className="text-blue-600">{formatCurrency(total)}</span>
            </div>
          </div>

          <div className="space-y-2">
            {/* Hold Cart Button */}
            {onHoldCart && (
              <Button
                variant="outline"
                fullWidth
                icon={Pause}
                onClick={onHoldCart}
                disabled={items.length === 0}
              >
                Hold Cart
              </Button>
            )}

            {/* Checkout Button */}
            <Button
              variant="primary"
              fullWidth
              onClick={onCheckout}
              disabled={items.length === 0}
            >
              Proceed to Payment
            </Button>
          </div>
        </>
      )}
    </div>
  );
};