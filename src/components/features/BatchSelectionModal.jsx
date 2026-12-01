import React, { useState, useMemo } from 'react';
import { Modal, Button, Badge } from '@/components/common';
import { Package, Calendar, AlertTriangle, CheckCircle } from 'lucide-react';
import { format, differenceInDays, parseISO } from 'date-fns';
import { formatCurrency, toPesewas, fromPesewas, multiply, sum } from '@/utils/money';
import { packLabel, packPriceCedis, stockInPacks, unitNameOf } from '@/utils/packSizes';

// The smallest units one of a selected batch's units holds (its pack's size, or 1)
const sizeOf = (selected) => (selected?.pack ? Number(selected.pack.size) : 1);

/**
 * BatchSelectionModal - Allows users to select which batch to sell from
 * when a product has multiple inventory batches. Each selected batch is sold
 * in the product's smallest unit or one of its packs (pack sizes): its
 * quantity counts that unit, never more than the batch holds.
 */
export const BatchSelectionModal = ({
    isOpen,
    onClose,
    product,
    onSelectBatch,
    requiredQuantity = 1,
}) => {
    const [selectedBatches, setSelectedBatches] = useState([]);

    // Sort batches by expiry date (FEFO - First Expiry First Out)
    const sortedBatches = useMemo(() => {
        if (!product?.batches) return [];
        return [...product.batches].sort((a, b) => {
            if (!a.expiry_date) return 1;
            if (!b.expiry_date) return -1;
            return new Date(a.expiry_date) - new Date(b.expiry_date);
        });
    }, [product]);

    // Calculate days until expiry
    const getDaysUntilExpiry = (expiryDate) => {
        if (!expiryDate) return null;
        const today = new Date();
        const expiry = parseISO(expiryDate);
        return differenceInDays(expiry, today);
    };

    // Get expiry status for styling
    const getExpiryStatus = (expiryDate) => {
        const days = getDaysUntilExpiry(expiryDate);
        if (days === null) return 'unknown';
        if (days < 0) return 'expired';
        if (days <= 30) return 'critical';
        if (days <= 90) return 'warning';
        return 'good';
    };

    // Handle batch selection
    const handleBatchClick = (batch) => {
        setSelectedBatches((prev) => {
            const isSelected = prev.some((b) => b.inventory_id === batch.inventory_id);
            if (isSelected) {
                return prev.filter((b) => b.inventory_id !== batch.inventory_id);
            }
            return [...prev, { ...batch, quantity: 1, pack: null }];
        });
    };

    // The most of a unit (pack) a batch holds: at least 1
    const maxOf = (inventoryId, pack) => {
        const batch = sortedBatches.find((b) => b.inventory_id === inventoryId);
        return Math.max(1, Math.floor((Number(batch?.stock) || 1) / (pack ? Number(pack.size) : 1)));
    };

    // Handle quantity change for a selected batch
    const handleQuantityChange = (inventoryId, quantity) => {
        setSelectedBatches((prev) =>
            prev.map((b) =>
                b.inventory_id === inventoryId ? { ...b, quantity: Math.min(Math.max(1, quantity), maxOf(inventoryId, b.pack)) } : b
            )
        );
    };

    // Sell a selected batch in another unit (a pack, or '' for the smallest unit)
    const handlePackChange = (inventoryId, packId) => {
        const pack = (product?.packs || []).find((row) => row.id === packId) || null;
        setSelectedBatches((prev) =>
            prev.map((b) =>
                b.inventory_id === inventoryId ? { ...b, pack, quantity: Math.min(b.quantity || 1, maxOf(inventoryId, pack)) } : b
            )
        );
    };

    // Calculate total selected quantity, in the smallest unit
    const totalSelectedQuantity = useMemo(() => {
        return selectedBatches.reduce((sum, b) => sum + (b.quantity || 0) * sizeOf(b), 0);
    }, [selectedBatches]);
    // The product's unit (Tablet); "units" for one without
    const unit = product?.unit_of_measure ? unitNameOf(product) : 'units';

    // Handle confirm selection
    const handleConfirm = () => {
        if (selectedBatches.length === 0) return;
        onSelectBatch(selectedBatches);
        setSelectedBatches([]);
        onClose();
    };

    // Handle auto-select FEFO (first expiry batch with enough stock)
    const handleAutoSelectFEFO = () => {
        let remainingQty = requiredQuantity;
        const autoSelected = [];

        for (const batch of sortedBatches) {
            if (remainingQty <= 0) break;
            const qtyFromBatch = Math.min(remainingQty, batch.stock);
            if (qtyFromBatch > 0) {
                autoSelected.push({ ...batch, quantity: qtyFromBatch });
                remainingQty -= qtyFromBatch;
            }
        }

        setSelectedBatches(autoSelected);
    };

    // Reset on modal close
    const handleClose = () => {
        setSelectedBatches([]);
        onClose();
    };

    if (!product) return null;

    return (
        <Modal
            isOpen={isOpen}
            onClose={handleClose}
            title="Select Batch"
            size="lg"
        >
            <div className="space-y-4">
                {/* Product Info Header */}
                <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
                    <div className="flex items-start gap-3">
                        <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900 rounded-lg flex items-center justify-center">
                            <Package className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                        </div>
                        <div className="flex-1">
                            <h3 className="font-semibold text-slate-900 dark:text-white">
                                {product.name}
                            </h3>
                            {product.generic_name && (
                                <p className="text-sm text-slate-500 dark:text-slate-400">
                                    {product.generic_name}
                                </p>
                            )}
                            <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                                Total Available: <span className="font-medium">{product.stock}</span> {unit}
                                {stockInPacks(product.stock, product) && (
                                    <span className="text-slate-500"> ({stockInPacks(product.stock, product)})</span>
                                )}
                            </p>
                        </div>
                    </div>
                </div>

                {/* Batch Selection Info */}
                <div className="flex items-center justify-between">
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                        This product has <span className="font-medium">{sortedBatches.length}</span> batches.
                        Select which batch(es) to sell from:
                    </p>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={handleAutoSelectFEFO}
                    >
                        Auto-Select (FEFO)
                    </Button>
                </div>

                {/* Batch List */}
                <div className="space-y-2 max-h-[300px] overflow-y-auto">
                    {sortedBatches.map((batch) => {
                        const isSelected = selectedBatches.some(
                            (b) => b.inventory_id === batch.inventory_id
                        );
                        const selectedBatch = selectedBatches.find(
                            (b) => b.inventory_id === batch.inventory_id
                        );
                        const expiryStatus = getExpiryStatus(batch.expiry_date);
                        const daysUntilExpiry = getDaysUntilExpiry(batch.expiry_date);

                        return (
                            <div
                                key={batch.inventory_id}
                                className={`border rounded-lg p-4 cursor-pointer transition-all ${
                                    isSelected
                                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                                        : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                                } ${expiryStatus === 'expired' ? 'opacity-50' : ''}`}
                                onClick={() => expiryStatus !== 'expired' && handleBatchClick(batch)}
                            >
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        {/* Selection indicator */}
                                        <div
                                            className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                                                isSelected
                                                    ? 'border-blue-500 bg-blue-500'
                                                    : 'border-slate-300 dark:border-slate-600'
                                            }`}
                                        >
                                            {isSelected && (
                                                <CheckCircle className="w-3 h-3 text-white" />
                                            )}
                                        </div>

                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className="font-medium text-slate-900 dark:text-white">
                                                    Batch: {batch.batch_number || 'N/A'}
                                                </span>
                                                <Badge
                                                    variant={
                                                        expiryStatus === 'expired'
                                                            ? 'danger'
                                                            : expiryStatus === 'critical'
                                                            ? 'danger'
                                                            : expiryStatus === 'warning'
                                                            ? 'warning'
                                                            : 'success'
                                                    }
                                                >
                                                    {expiryStatus === 'expired'
                                                        ? 'Expired'
                                                        : expiryStatus === 'critical'
                                                        ? `${daysUntilExpiry}d left`
                                                        : expiryStatus === 'warning'
                                                        ? `${daysUntilExpiry}d left`
                                                        : 'Good'}
                                                </Badge>
                                            </div>
                                            <div className="flex items-center gap-4 mt-1 text-sm text-slate-500 dark:text-slate-400">
                                                <span className="flex items-center gap-1">
                                                    <Calendar className="w-3 h-3" />
                                                    {batch.expiry_date
                                                        ? format(parseISO(batch.expiry_date), 'MMM dd, yyyy')
                                                        : 'No expiry'}
                                                </span>
                                                <span>Stock: {batch.stock}</span>
                                                <span>{formatCurrency(batch.price)}</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Quantity selector when selected */}
                                    {isSelected && (
                                        <div
                                            className="flex items-center gap-2"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            {product.packs?.length > 0 && (
                                                <select
                                                    aria-label={`Unit for batch ${batch.batch_number}`}
                                                    value={selectedBatch?.pack?.id || ''}
                                                    onChange={(e) => handlePackChange(batch.inventory_id, e.target.value)}
                                                    className="px-1.5 py-1 border border-slate-300 dark:border-slate-600 rounded text-sm bg-white dark:bg-slate-700"
                                                >
                                                    <option value="">{unit}</option>
                                                    {product.packs
                                                        .filter((pack) => Number(pack.size) <= Number(batch.stock))
                                                        .map((pack) => (
                                                            <option key={pack.id} value={pack.id}>
                                                                {packLabel(pack)} {formatCurrency(packPriceCedis(batch.price, pack))}
                                                            </option>
                                                        ))}
                                                </select>
                                            )}
                                            <label className="text-sm text-slate-600 dark:text-slate-300">
                                                Qty:
                                            </label>
                                            <input
                                                type="number"
                                                min="1"
                                                max={maxOf(batch.inventory_id, selectedBatch?.pack)}
                                                value={selectedBatch?.quantity || 1}
                                                onChange={(e) =>
                                                    handleQuantityChange(
                                                        batch.inventory_id,
                                                        parseInt(e.target.value) || 1
                                                    )
                                                }
                                                className="w-16 px-2 py-1 border border-slate-300 dark:border-slate-600 rounded text-center text-sm"
                                            />
                                        </div>
                                    )}
                                </div>

                                {/* Expiry warning */}
                                {expiryStatus === 'critical' && (
                                    <div className="flex items-center gap-2 mt-2 text-red-600 dark:text-red-400 text-sm">
                                        <AlertTriangle className="w-4 h-4" />
                                        <span>Expires soon - sell first!</span>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>

                {/* Selection Summary */}
                {selectedBatches.length > 0 && (
                    <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3">
                        <div className="flex items-center justify-between">
                            <span className="text-sm text-green-800 dark:text-green-200">
                                Selected: {totalSelectedQuantity} {unit} from{' '}
                                {selectedBatches.length} batch(es)
                            </span>
                            <span className="font-medium text-green-800 dark:text-green-200">
                                Total:{' '}
                                {formatCurrency(
                                    fromPesewas(sum(selectedBatches.map((b) => multiply(toPesewas(packPriceCedis(b.price, b.pack)), b.quantity))))
                                )}
                            </span>
                        </div>
                    </div>
                )}

                {/* Actions */}
                <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
                    <Button variant="ghost" onClick={handleClose}>
                        Cancel
                    </Button>
                    <Button
                        variant="primary"
                        onClick={handleConfirm}
                        disabled={selectedBatches.length === 0}
                    >
                        Add to Cart ({totalSelectedQuantity} {unit})
                    </Button>
                </div>
            </div>
        </Modal>
    );
};
