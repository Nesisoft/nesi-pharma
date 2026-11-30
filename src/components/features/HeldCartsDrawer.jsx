import React, { useState, useEffect } from 'react';
import {
  X,
  ShoppingCart,
  Clock,
  Phone,
  User,
  Trash2,
  RotateCcw,
  Search,
  Eye,
  AlertTriangle,
} from 'lucide-react';
import { Button, Input, Modal, Badge } from '@/components/common';
import {
  getHeldCarts,
  restoreHeldCart,
  deleteHeldCart,
  clearAllHeldCarts,
  searchHeldCarts,
} from '@/services/heldCarts';
import toast from 'react-hot-toast';
import { formatCurrency } from '@/utils/money';

export const HeldCartsDrawer = ({
  isOpen,
  onClose,
  branchId,
  onRestoreCart,
  currentCartHasItems,
}) => {
  const [heldCarts, setHeldCarts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showPreview, setShowPreview] = useState(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(null);
  const [showClearAllConfirm, setShowClearAllConfirm] = useState(false);
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(null);

  useEffect(() => {
    if (isOpen && branchId) {
      loadHeldCarts();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loadHeldCarts is redefined every render: load when the drawer opens
  }, [isOpen, branchId]);

  const loadHeldCarts = async () => {
    try {
      setLoading(true);
      const carts = await getHeldCarts(branchId);
      setHeldCarts(carts);
    } catch (error) {
      console.error('Error loading held carts:', error);
      toast.error('Failed to load held carts');
    } finally {
      setLoading(false);
    }
  };

  const handleSearch = async (term) => {
    setSearchTerm(term);
    try {
      if (term.trim()) {
        const results = await searchHeldCarts(branchId, term);
        setHeldCarts(results);
      } else {
        await loadHeldCarts();
      }
    } catch (error) {
      console.error('Error searching held carts:', error);
    }
  };

  const handleRestore = async (cart) => {
    // If current cart has items, confirm before replacing
    if (currentCartHasItems) {
      setShowRestoreConfirm(cart);
      return;
    }

    await performRestore(cart.id);
  };

  const performRestore = async (cartId, merge = false) => {
    try {
      const items = await restoreHeldCart(cartId);
      onRestoreCart(items, merge);
      toast.success('Cart restored successfully');
      setShowRestoreConfirm(null);
      await loadHeldCarts();

      // Close drawer if no more held carts
      if (heldCarts.length <= 1) {
        onClose();
      }
    } catch (error) {
      console.error('Error restoring cart:', error);
      toast.error('Failed to restore cart');
    }
  };

  const handleDelete = async (cartId) => {
    try {
      await deleteHeldCart(cartId);
      toast.success('Held cart deleted');
      setShowDeleteConfirm(null);
      await loadHeldCarts();
    } catch (error) {
      console.error('Error deleting cart:', error);
      toast.error('Failed to delete cart');
    }
  };

  const handleClearAll = async () => {
    try {
      await clearAllHeldCarts(branchId);
      toast.success('All held carts cleared');
      setShowClearAllConfirm(false);
      setHeldCarts([]);
      onClose();
    } catch (error) {
      console.error('Error clearing carts:', error);
      toast.error('Failed to clear carts');
    }
  };

  const getAgeColor = (ageStatus) => {
    switch (ageStatus) {
      case 'fresh':
        return 'bg-green-100 text-green-700 border-green-200';
      case 'aging':
        return 'bg-yellow-100 text-yellow-700 border-yellow-200';
      case 'old':
        return 'bg-red-100 text-red-700 border-red-200';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  const getAgeIcon = (ageStatus) => {
    if (ageStatus === 'old') {
      return <AlertTriangle className="w-3 h-3" />;
    }
    return <Clock className="w-3 h-3" />;
  };

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 z-40 transition-opacity"
        onClick={onClose}
      />

      {/* Drawer */}
      <div className="fixed right-0 top-0 h-full w-full max-w-md bg-white dark:bg-slate-800 shadow-xl z-50 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-lg">
              <ShoppingCart className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Held Carts
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {heldCarts.length} cart{heldCarts.length !== 1 ? 's' : ''} on hold
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>

        {/* Search */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-700">
          <Input
            placeholder="Search by customer name or phone..."
            icon={Search}
            value={searchTerm}
            onChange={(e) => handleSearch(e.target.value)}
          />
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
            </div>
          ) : heldCarts.length === 0 ? (
            <div className="text-center py-12">
              <ShoppingCart className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-4" />
              <p className="text-slate-500 dark:text-slate-400">
                {searchTerm ? 'No matching carts found' : 'No held carts'}
              </p>
              <p className="text-sm text-slate-400 dark:text-slate-500 mt-1">
                {searchTerm
                  ? 'Try a different search term'
                  : 'Hold a cart from the POS to see it here'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {heldCarts.map((cart) => (
                <div
                  key={cart.id}
                  className="border border-slate-200 dark:border-slate-700 rounded-lg p-4 hover:border-blue-300 dark:hover:border-blue-600 transition-colors"
                >
                  {/* Cart Header */}
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <User className="w-4 h-4 text-slate-400" />
                        <span className="font-medium text-slate-900 dark:text-white">
                          {cart.label}
                        </span>
                      </div>
                      {cart.phone && (
                        <div className="flex items-center gap-2 mt-1">
                          <Phone className="w-3 h-3 text-slate-400" />
                          <span className="text-sm text-slate-500 dark:text-slate-400">
                            {cart.phone}
                          </span>
                        </div>
                      )}
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-full border ${getAgeColor(
                        cart.ageStatus
                      )}`}
                    >
                      {getAgeIcon(cart.ageStatus)}
                      {cart.timeHeld}
                    </span>
                  </div>

                  {/* Cart Info */}
                  <div className="flex items-center justify-between text-sm mb-3">
                    <span className="text-slate-500 dark:text-slate-400">
                      {cart.item_count} item{cart.item_count !== 1 ? 's' : ''}
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {formatCurrency(cart.subtotal)}
                    </span>
                  </div>

                  {/* Actions */}
                  <div className="flex gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={RotateCcw}
                      onClick={() => handleRestore(cart)}
                      className="flex-1"
                    >
                      Restore
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Eye}
                      onClick={() => setShowPreview(cart)}
                      title="Preview items"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Trash2}
                      onClick={() => setShowDeleteConfirm(cart)}
                      className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20"
                      title="Delete"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        {heldCarts.length > 0 && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-700">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowClearAllConfirm(true)}
              className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20 w-full"
            >
              Clear All Held Carts
            </Button>
          </div>
        )}
      </div>

      {/* Preview Modal */}
      <Modal
        isOpen={!!showPreview}
        onClose={() => setShowPreview(null)}
        title={`Cart Preview - ${showPreview?.label}`}
        size="md"
      >
        {showPreview && (
          <div className="space-y-4">
            <div className="flex items-center justify-between text-sm text-slate-500 dark:text-slate-400">
              <span>Held {showPreview.timeHeld}</span>
              {showPreview.phone && <span>Phone: {showPreview.phone}</span>}
            </div>

            <div className="max-h-60 overflow-y-auto border rounded-lg divide-y dark:divide-slate-700">
              {showPreview.items.map((item, index) => (
                <div
                  key={index}
                  className="p-3 flex justify-between items-center"
                >
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white">
                      {item.name}
                    </p>
                    <p className="text-sm text-slate-500 dark:text-slate-400">
                      {formatCurrency(item.price)} × {item.quantity}
                    </p>
                  </div>
                  <span className="font-medium text-slate-900 dark:text-white">
                    {formatCurrency(item.price * item.quantity)}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex justify-between items-center pt-4 border-t dark:border-slate-700">
              <span className="font-medium text-slate-900 dark:text-white">Total</span>
              <span className="text-xl font-bold text-blue-600">
                {formatCurrency(showPreview.subtotal)}
              </span>
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button variant="ghost" onClick={() => setShowPreview(null)}>
                Close
              </Button>
              <Button
                variant="primary"
                icon={RotateCcw}
                onClick={() => {
                  setShowPreview(null);
                  handleRestore(showPreview);
                }}
              >
                Restore Cart
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Confirm Modal */}
      <Modal
        isOpen={!!showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(null)}
        title="Delete Held Cart"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mb-4">
              <Trash2 className="w-6 h-6 text-red-600" />
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              Delete cart for{' '}
              <span className="font-bold">{showDeleteConfirm?.label}</span>?
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-2">
              This will permanently remove {showDeleteConfirm?.item_count} items
              ({formatCurrency(showDeleteConfirm?.subtotal)})
            </p>
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button variant="ghost" onClick={() => setShowDeleteConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => handleDelete(showDeleteConfirm.id)}
            >
              Delete Cart
            </Button>
          </div>
        </div>
      </Modal>

      {/* Clear All Confirm Modal */}
      <Modal
        isOpen={showClearAllConfirm}
        onClose={() => setShowClearAllConfirm(false)}
        title="Clear All Held Carts"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mb-4">
              <AlertTriangle className="w-6 h-6 text-red-600" />
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              Clear all {heldCarts.length} held carts?
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-2">
              This action cannot be undone.
            </p>
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button variant="ghost" onClick={() => setShowClearAllConfirm(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleClearAll}>
              Clear All
            </Button>
          </div>
        </div>
      </Modal>

      {/* Restore Confirm Modal (when current cart has items) */}
      <Modal
        isOpen={!!showRestoreConfirm}
        onClose={() => setShowRestoreConfirm(null)}
        title="Restore Cart"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-blue-100 dark:bg-blue-900/30 rounded-full flex items-center justify-center mb-4">
              <RotateCcw className="w-6 h-6 text-blue-600" />
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              Your current cart has items. What would you like to do?
            </p>
          </div>
          <div className="flex flex-col gap-2 pt-4 border-t dark:border-slate-700">
            <Button
              variant="primary"
              onClick={() => performRestore(showRestoreConfirm.id, false)}
            >
              Replace Current Cart
            </Button>
            <Button
              variant="outline"
              onClick={() => performRestore(showRestoreConfirm.id, true)}
            >
              Merge with Current Cart
            </Button>
            <Button variant="ghost" onClick={() => setShowRestoreConfirm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
};

export default HeldCartsDrawer;
