import React, { useState, useEffect, useRef } from 'react';
import { Card, Input, Button, Modal, Badge, Table, ExportButton } from '@/components/common';
import { Receipt } from '@/components/features';
import { Search, Printer, Eye, Calendar, Filter, Download, RotateCcw, AlertTriangle, CheckCircle, TrendingUp, DollarSign, CreditCard, Activity, Lock } from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { generateReceiptData, printReceipt, formatCurrency, formatReceiptDate } from '@/services/receipt';
import { getSaleForRefund, processRefund, refundCashPaidOut, REFUND_REASONS, REFUND_REASON_LABELS } from '@/services/returns';
import { getRefundTill } from '@/services/cashReconciliation';
import toast from 'react-hot-toast';

const NO_TILL_INFO = { status: 'idle', data: null };

// The refund dialog's line about the till: which till the cash comes out of,
// or a warning that none is open (the cash would be in no cash-up, or the
// pharmacy refuses the refund). Nothing for a refund that pays out no cash.
const RefundTillNotice = ({ info, method, refundTotal }) => {
    if (info.status !== 'ready' || !info.data) return null;
    const { till, cashRefundNeedsTill, sale } = info.data;
    const cashOut = refundCashPaidOut({ method, amount: refundTotal, sale });
    if (cashOut <= 0) return null;

    // original_method on a sale paid partly in cash: only the cash part
    const partCash = method === 'original_method' && cashOut < refundTotal
        ? `Pay ${formatCurrency(cashOut)} of this refund in cash; the rest goes back the way it was paid. `
        : '';

    if (till) {
        const whose = till.own ? 'your till' : `till ${till.sessionNumber}${till.userName ? ` (${till.userName})` : ''}`;
        return (
            <div data-testid="refund-till" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                {partCash}The cash comes out of {whose}{till.own ? ` (${till.sessionNumber})` : ''}.
            </div>
        );
    }

    return (
        <div
            data-testid="refund-till"
            role="alert"
            className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${cashRefundNeedsTill
                ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-900/20 dark:text-red-100'
                : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100'}`}
        >
            <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <p>
                {partCash}
                {cashRefundNeedsTill
                    ? `No till is open in this branch, and this pharmacy needs one for refunds paid in cash. Open a till on the Cash Reconciliation page first, or give store credit.`
                    : `No till is open in this branch, so the ${formatCurrency(cashOut)} paid out in cash will not be in any cash-up. Open a till first if the cash comes from the drawer.`}
            </p>
        </div>
    );
};

export const Sales = () => {
    const { userId, branchId, organizationId, user } = useAuth();
    const { hasSalesRefund } = useFeatures();
    const [sales, setSales] = useState([]);
    const [filteredSales, setFilteredSales] = useState([]);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [dateFilter, setDateFilter] = useState('all');
    const [showReceiptModal, setShowReceiptModal] = useState(false);
    const [receiptData, setReceiptData] = useState(null);
    const [isPrinting, setIsPrinting] = useState(false);

    // Refund state
    const [showRefundModal, setShowRefundModal] = useState(false);
    const [refundSale, setRefundSale] = useState(null);
    const [refundItems, setRefundItems] = useState([]);
    const [refundReason, setRefundReason] = useState('');
    const [refundNotes, setRefundNotes] = useState('');
    const [refundMethod, setRefundMethod] = useState('cash');
    const [isProcessingRefund, setIsProcessingRefund] = useState(false);
    const [showRefundSuccess, setShowRefundSuccess] = useState(false);
    const [lastRefundAmount, setLastRefundAmount] = useState(0);
    // The till a cash refund comes out of (GET /cash-sessions/till), so the
    // dialog can warn when none is open and the cash would be in no cash-up
    const [refundTill, setRefundTill] = useState(NO_TILL_INFO);
    const refundTillRequest = useRef(null);

    useEffect(() => {
        if (branchId) {
            loadSales();
        }
    }, [branchId]);

    useEffect(() => {
        filterSales();
    }, [searchTerm, dateFilter, sales]);

    const loadSales = async () => {
        try {
            setLoading(true);
            const response = await api.get('/sales', { limit: 500 });

            if (response.success && response.data) {
                // Filter out fully refunded sales - show completed and partially refunded sales
                const activeSales = response.data.filter(sale =>
                    sale.status === 'completed' || sale.status === 'partially_refunded'
                );

                // Enrich with calculated fields
                const enrichedSales = activeSales.map(sale => ({
                    ...sale,
                    itemCount: sale.item_count || 0,
                    netItemCount: sale.net_item_count || sale.item_count || 0,
                    displayAmount: sale.net_amount ?? sale.total_amount,
                    hasRefunds: (sale.refund_total || 0) > 0,
                }));

                setSales(enrichedSales);
                setFilteredSales(enrichedSales);
            }
        } catch (error) {
            console.error('Error loading sales:', error);
            toast.error('Failed to load sales');
        } finally {
            setLoading(false);
        }
    };

    const filterSales = () => {
        let filtered = [...sales];

        // Search filter
        if (searchTerm.trim()) {
            const search = searchTerm.toLowerCase();
            filtered = filtered.filter(sale =>
                sale.sale_number.toLowerCase().includes(search)
            );
        }

        // Date filter
        const now = new Date();
        switch (dateFilter) {
            case 'today':
                filtered = filtered.filter(sale => {
                    const saleDate = new Date(sale.sale_date);
                    return saleDate.toDateString() === now.toDateString();
                });
                break;
            case 'week':
                const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
                filtered = filtered.filter(sale => new Date(sale.sale_date) >= weekAgo);
                break;
            case 'month':
                const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
                filtered = filtered.filter(sale => new Date(sale.sale_date) >= monthAgo);
                break;
            default:
                break;
        }

        setFilteredSales(filtered);
    };

    const viewReceipt = async (saleId) => {
        try {
            const receipt = await generateReceiptData(saleId, organizationId);
            setReceiptData(receipt);
            setShowReceiptModal(true);
            return receipt;
        } catch (error) {
            console.error('Error loading receipt:', error);
            toast.error('Failed to load receipt');
            return null;
        }
    };

    // Print to the saved receipt printer, else through the print dialog
    const handlePrintReceipt = async (receipt) => {
        if (!receipt) return;
        setIsPrinting(true);
        try {
            const result = await printReceipt(receipt);
            if (result.method === 'silent') {
                toast.success(`Receipt sent to ${result.printerName}`);
            } else if (result.silentError) {
                toast.error(`Could not print to ${result.printerName}: ${result.silentError}. Choose a printer in the dialog.`);
            } else if (!result.success) {
                toast.error('Failed to print receipt');
            }
        } catch (error) {
            console.error('Print error:', error);
            toast.error('Failed to print receipt');
        } finally {
            setIsPrinting(false);
        }
    };

    const getStatusBadge = (status, hasRefunds = false) => {
        switch (status) {
            case 'completed':
                // Show indicator if sale has partial refunds but status wasn't updated
                if (hasRefunds) {
                    return <Badge variant="warning">Partial Refund</Badge>;
                }
                return <Badge variant="success">Completed</Badge>;
            case 'partially_refunded':
                return <Badge variant="warning">Partial Refund</Badge>;
            case 'refunded':
                return <Badge variant="danger">Refunded</Badge>;
            case 'pending':
                return <Badge variant="warning">Pending</Badge>;
            default:
                return <Badge variant="default">{status}</Badge>;
        }
    };

    // Calculate total using net amounts (after refunds)
    const getTotalSales = () => {
        return filteredSales.reduce((sum, sale) => sum + (sale.displayAmount ?? sale.total_amount), 0);
    };

    // Open refund modal for a sale
    const openRefundModal = async (saleId) => {
        try {
            const saleData = await getSaleForRefund(saleId);
            if (saleData.items.length === 0) {
                toast.error('All items from this sale have already been refunded');
                return;
            }
            setRefundSale(saleData);
            // Initialize refund items with all items selected for full refund
            setRefundItems(
                saleData.items.map((item) => ({
                    saleItemId: item.id,
                    productName: item.product_name,
                    unitPrice: item.unit_price,
                    maxQuantity: item.max_returnable,
                    quantityToReturn: item.max_returnable,
                    restoreInventory: true,
                }))
            );
            setRefundReason('');
            setRefundNotes('');
            setRefundMethod('cash');
            setShowRefundModal(true);
            loadRefundTill(saleId);
        } catch (error) {
            console.error('Error loading sale for refund:', error);
            toast.error(error.message || 'Failed to load sale for refund');
        }
    };

    // Which till a refund of this sale is paid from (none: the dialog warns).
    // If it can't be loaded the dialog just says nothing about the till.
    const loadRefundTill = async (saleId) => {
        refundTillRequest.current = saleId;
        setRefundTill({ status: 'loading', data: null });
        try {
            const data = await getRefundTill(saleId);
            if (refundTillRequest.current === saleId) setRefundTill({ status: 'ready', data });
        } catch (error) {
            console.error('Error loading the till for a refund:', error);
            if (refundTillRequest.current === saleId) setRefundTill({ status: 'failed', data: null });
        }
    };

    // Update quantity for a refund item
    const updateRefundItemQuantity = (saleItemId, quantity) => {
        setRefundItems((prev) =>
            prev.map((item) =>
                item.saleItemId === saleItemId
                    ? { ...item, quantityToReturn: Math.max(0, Math.min(quantity, item.maxQuantity)) }
                    : item
            )
        );
    };

    // Toggle restore inventory for a refund item
    const toggleRestoreInventory = (saleItemId) => {
        setRefundItems((prev) =>
            prev.map((item) =>
                item.saleItemId === saleItemId
                    ? { ...item, restoreInventory: !item.restoreInventory }
                    : item
            )
        );
    };

    // Calculate total refund amount
    const calculateRefundTotal = () => {
        return refundItems.reduce(
            (sum, item) => sum + item.unitPrice * item.quantityToReturn,
            0
        );
    };

    // Process the refund
    const handleProcessRefund = async () => {
        if (!refundReason) {
            toast.error('Please select a refund reason');
            return;
        }

        const itemsToRefund = refundItems.filter((item) => item.quantityToReturn > 0);
        if (itemsToRefund.length === 0) {
            toast.error('Please select at least one item to refund');
            return;
        }

        setIsProcessingRefund(true);
        try {
            const result = await processRefund({
                saleId: refundSale.id,
                branchId,
                userId,
                items: itemsToRefund.map((item) => ({
                    saleItemId: item.saleItemId,
                    quantityToReturn: item.quantityToReturn,
                    restoreInventory: item.restoreInventory,
                })),
                reason: refundReason,
                notes: refundNotes,
                refundMethod,
            });

            setLastRefundAmount(result.totalRefundAmount);
            setShowRefundModal(false);
            setShowRefundSuccess(true);

            // Paid out in cash with no till open: no cash-up takes it off a drawer
            const cashPaidOut = refundCashPaidOut({
                method: refundMethod,
                amount: result.totalRefundAmount,
                sale: refundTill.data?.sale,
            });
            if (!result.cashSessionId && cashPaidOut > 0) {
                toast(
                    `No till was open, so the ${formatCurrency(cashPaidOut)} paid out in cash is not in any cash-up. The Cash Reconciliation page lists it for today.`,
                    { duration: 10000 }
                );
            }

            // Reload sales to update status
            await loadSales();

            toast.success(
                result.isFullRefund
                    ? 'Sale fully refunded'
                    : 'Partial refund processed successfully'
            );
        } catch (error) {
            console.error('Error processing refund:', error);
            toast.error(error.message || 'Failed to process refund');
            // Refused for want of a till: show whether one is open now
            if (error.code === 'CASH_SESSION_REQUIRED') {
                loadRefundTill(refundSale.id);
            }
        } finally {
            setIsProcessingRefund(false);
        }
    };

    const columns = [
        {
            header: 'Receipt No.',
            accessor: 'sale_number',
            render: (row) => (
                <span className="font-mono text-sm">{row.sale_number}</span>
            ),
        },
        {
            header: 'Date & Time',
            accessor: 'sale_date',
            render: (row) => {
                const { date, time } = formatReceiptDate(row.sale_date);
                return (
                    <div>
                        <div className="font-medium">{date}</div>
                        <div className="text-xs text-slate-500">{time}</div>
                    </div>
                );
            },
        },
        {
            header: 'Items',
            accessor: 'itemCount',
            render: (row) => (
                <span className="text-slate-600 dark:text-slate-300">{row.itemCount} items</span>
            ),
        },
        {
            header: 'Payment',
            accessor: 'payment_method',
            render: (row) => (
                <Badge variant="default">{row.payment_method}</Badge>
            ),
        },
        {
            header: 'Total',
            accessor: 'total_amount',
            render: (row) => (
                <span className="font-bold text-slate-900 dark:text-white">
                    {formatCurrency(row.total_amount)}
                </span>
            ),
        },
        {
            header: 'Status',
            accessor: 'status',
            render: (row) => getStatusBadge(row.status),
        },
        {
            header: 'Actions',
            accessor: 'actions',
            render: (row) => (
                <div className="flex gap-2">
                    <Button
                        size="sm"
                        variant="ghost"
                        icon={Eye}
                        onClick={() => viewReceipt(row.id)}
                        title="View Receipt"
                    />
                    <Button
                        size="sm"
                        variant="ghost"
                        icon={Printer}
                        onClick={async () => {
                            const receipt = await viewReceipt(row.id);
                            await handlePrintReceipt(receipt);
                        }}
                        title="Print Receipt"
                    />
                    {row.status === 'completed' && hasSalesRefund && (
                        <Button
                            size="sm"
                            variant="ghost"
                            icon={RotateCcw}
                            onClick={() => openRefundModal(row.id)}
                            title="Process Refund"
                            className="text-orange-600 hover:text-orange-700 hover:bg-orange-50"
                        />
                    )}
                    {row.status === 'completed' && !hasSalesRefund && (
                        <Button
                            size="sm"
                            variant="ghost"
                            icon={Lock}
                            onClick={() => toast.error('Refunds require Standard tier or higher')}
                            title="Upgrade to access refunds"
                            className="text-slate-400 cursor-not-allowed"
                        />
                    )}
                </div>
            ),
        },
    ];

    return (
        <div>
            <div className="mb-6">
                <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Sales History</h1>
                <p className="text-slate-600 dark:text-slate-300 mt-1">View and manage your sales transactions</p>
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
                <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-blue-100 dark:bg-blue-800/50 rounded-lg">
                            <TrendingUp className="w-6 h-6 text-blue-600 dark:text-blue-400" />
                        </div>
                        <div>
                            <div className="text-blue-600 dark:text-blue-400 text-sm font-medium">Total Sales</div>
                            <div className="text-2xl font-bold text-blue-900 dark:text-blue-100">
                                {formatCurrency(getTotalSales())}
                            </div>
                            <div className="text-xs text-blue-600 dark:text-blue-400 mt-1">
                                {filteredSales.length} transactions
                            </div>
                        </div>
                    </div>
                </Card>
                <Card className="bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-green-100 dark:bg-green-800/50 rounded-lg">
                            <DollarSign className="w-6 h-6 text-green-600 dark:text-green-400" />
                        </div>
                        <div>
                            <div className="text-green-600 dark:text-green-400 text-sm font-medium">Cash Sales</div>
                            <div className="text-2xl font-bold text-green-900 dark:text-green-100">
                                {formatCurrency(
                                    filteredSales
                                        .filter(s => s.payment_method === 'Cash')
                                        .reduce((sum, s) => sum + s.total_amount, 0)
                                )}
                            </div>
                        </div>
                    </div>
                </Card>
                <Card className="bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-purple-100 dark:bg-purple-800/50 rounded-lg">
                            <CreditCard className="w-6 h-6 text-purple-600 dark:text-purple-400" />
                        </div>
                        <div>
                            <div className="text-purple-600 dark:text-purple-400 text-sm font-medium">Card/Mobile</div>
                            <div className="text-2xl font-bold text-purple-900 dark:text-purple-100">
                                {formatCurrency(
                                    filteredSales
                                        .filter(s => s.payment_method !== 'Cash')
                                        .reduce((sum, s) => sum + s.total_amount, 0)
                                )}
                            </div>
                        </div>
                    </div>
                </Card>
                <Card className="bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-800">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-orange-100 dark:bg-orange-800/50 rounded-lg">
                            <Activity className="w-6 h-6 text-orange-600 dark:text-orange-400" />
                        </div>
                        <div>
                            <div className="text-orange-600 dark:text-orange-400 text-sm font-medium">Avg. Transaction</div>
                            <div className="text-2xl font-bold text-orange-900 dark:text-orange-100">
                                {formatCurrency(
                                    filteredSales.length > 0
                                        ? getTotalSales() / filteredSales.length
                                        : 0
                                )}
                            </div>
                        </div>
                    </div>
                </Card>
            </div>

            {/* Filters */}
            <Card className="mb-6">
                <div className="flex flex-wrap gap-4 items-end">
                    <div className="flex-1 min-w-[200px]">
                        <Input
                            placeholder="Search by receipt number..."
                            icon={Search}
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                        />
                    </div>
                    <div className="flex gap-2">
                        {['all', 'today', 'week', 'month'].map((filter) => (
                            <Button
                                key={filter}
                                variant={dateFilter === filter ? 'primary' : 'outline'}
                                size="sm"
                                onClick={() => setDateFilter(filter)}
                            >
                                {filter.charAt(0).toUpperCase() + filter.slice(1)}
                            </Button>
                        ))}
                    </div>
                    <ExportButton
                        data={filteredSales}
                        columns={[
                            { key: 'sale_number', header: 'Receipt No.' },
                            { key: 'sale_date', header: 'Date' },
                            { key: 'itemCount', header: 'Items' },
                            { key: 'payment_method', header: 'Payment Method' },
                            { key: 'total_amount', header: 'Total Amount' },
                            { key: 'status', header: 'Status' },
                        ]}
                        filename="sales"
                        sheetName="Sales History"
                    />
                </div>
            </Card>

            {/* Sales Table */}
            <Card>
                {loading ? (
                    <div className="text-center py-12">
                        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
                        <p className="mt-4 text-slate-600 dark:text-slate-300">Loading sales...</p>
                    </div>
                ) : filteredSales.length === 0 ? (
                    <div className="text-center py-12">
                        <Calendar className="w-12 h-12 text-slate-400 mx-auto mb-4" />
                        <p className="text-slate-600 dark:text-slate-300">No sales found</p>
                        <p className="text-sm text-slate-500 mt-1">
                            {searchTerm || dateFilter !== 'all'
                                ? 'Try adjusting your filters'
                                : 'Complete a sale to see it here'}
                        </p>
                    </div>
                ) : (
                    <Table
                        columns={columns}
                        data={filteredSales}
                        emptyMessage="No sales found"
                    />
                )}
            </Card>

            {/* Receipt Modal */}
            <Modal
                isOpen={showReceiptModal}
                onClose={() => {
                    setShowReceiptModal(false);
                    setReceiptData(null);
                }}
                title="Receipt"
                size="md"
            >
                <div className="space-y-4">
                    {/* Receipt Preview */}
                    <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 max-h-[500px] overflow-y-auto">
                        <Receipt receiptData={receiptData} />
                    </div>

                    {/* Actions */}
                    <div className="flex justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-700">
                        <Button
                            variant="ghost"
                            onClick={() => {
                                setShowReceiptModal(false);
                                setReceiptData(null);
                            }}
                        >
                            Close
                        </Button>
                        <Button
                            variant="primary"
                            icon={Printer}
                            onClick={() => handlePrintReceipt(receiptData)}
                            disabled={isPrinting}
                        >
                            {isPrinting ? 'Printing...' : 'Print Receipt'}
                        </Button>
                    </div>
                </div>
            </Modal>

            {/* Refund Modal */}
            <Modal
                isOpen={showRefundModal}
                onClose={() => setShowRefundModal(false)}
                title="Process Refund"
                size="lg"
            >
                {refundSale && (
                    <div className="space-y-6">
                        {/* Sale Info */}
                        <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
                            <div className="flex justify-between items-start">
                                <div>
                                    <p className="text-sm text-slate-500">Receipt Number</p>
                                    <p className="font-mono font-medium">{refundSale.sale_number}</p>
                                </div>
                                <div className="text-right">
                                    <p className="text-sm text-slate-500">Original Total</p>
                                    <p className="font-bold text-lg">{formatCurrency(refundSale.total_amount)}</p>
                                </div>
                            </div>
                        </div>

                        {/* Items to Refund */}
                        <div>
                            <h3 className="font-medium text-slate-900 dark:text-white mb-3">Select Items to Refund</h3>
                            <div className="space-y-3 max-h-[250px] overflow-y-auto">
                                {refundItems.map((item) => (
                                    <div
                                        key={item.saleItemId}
                                        className="border border-slate-200 dark:border-slate-700 rounded-lg p-4"
                                    >
                                        <div className="flex justify-between items-start mb-3">
                                            <div>
                                                <p className="font-medium text-slate-900 dark:text-white">{item.productName}</p>
                                                <p className="text-sm text-slate-500">
                                                    {formatCurrency(item.unitPrice)} each
                                                </p>
                                            </div>
                                            <div className="text-right">
                                                <p className="font-medium text-slate-900 dark:text-white">
                                                    {formatCurrency(item.unitPrice * item.quantityToReturn)}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-4">
                                            <div className="flex items-center gap-2">
                                                <label className="text-sm text-slate-600 dark:text-slate-300">Qty to return:</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    max={item.maxQuantity}
                                                    value={item.quantityToReturn}
                                                    onChange={(e) =>
                                                        updateRefundItemQuantity(
                                                            item.saleItemId,
                                                            parseInt(e.target.value) || 0
                                                        )
                                                    }
                                                    className="w-20 px-3 py-1 border border-slate-300 rounded-lg text-center"
                                                />
                                                <span className="text-sm text-slate-500">
                                                    of {item.maxQuantity}
                                                </span>
                                            </div>
                                            <label className="flex items-center gap-2 text-sm">
                                                <input
                                                    type="checkbox"
                                                    checked={item.restoreInventory}
                                                    onChange={() => toggleRestoreInventory(item.saleItemId)}
                                                    className="rounded border-slate-300"
                                                />
                                                Restore to inventory
                                            </label>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Refund Reason */}
                        <div>
                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                                Refund Reason <span className="text-red-500">*</span>
                            </label>
                            <select
                                value={refundReason}
                                onChange={(e) => setRefundReason(e.target.value)}
                                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            >
                                <option value="">Select a reason...</option>
                                {Object.entries(REFUND_REASON_LABELS).map(([key, label]) => (
                                    <option key={key} value={key}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Refund Method */}
                        <div>
                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                                Refund Method
                            </label>
                            <div className="flex gap-4">
                                {['cash', 'original_method', 'store_credit'].map((method) => (
                                    <label key={method} className="flex items-center gap-2">
                                        <input
                                            type="radio"
                                            name="refundMethod"
                                            value={method}
                                            checked={refundMethod === method}
                                            onChange={(e) => setRefundMethod(e.target.value)}
                                            className="border-slate-300"
                                        />
                                        <span className="text-sm capitalize">
                                            {method.replace('_', ' ')}
                                        </span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        {/* Where the cash comes from */}
                        <RefundTillNotice
                            info={refundTill}
                            method={refundMethod}
                            refundTotal={calculateRefundTotal()}
                        />

                        {/* Notes */}
                        <div>
                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                                Notes (Optional)
                            </label>
                            <textarea
                                value={refundNotes}
                                onChange={(e) => setRefundNotes(e.target.value)}
                                placeholder="Add any additional notes..."
                                rows={2}
                                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            />
                        </div>

                        {/* Refund Total */}
                        <div className="bg-orange-50 border border-orange-200 rounded-lg p-4">
                            <div className="flex justify-between items-center">
                                <div className="flex items-center gap-2">
                                    <AlertTriangle className="w-5 h-5 text-orange-600" />
                                    <span className="font-medium text-orange-900">Total Refund Amount</span>
                                </div>
                                <span className="text-2xl font-bold text-orange-900">
                                    {formatCurrency(calculateRefundTotal())}
                                </span>
                            </div>
                        </div>

                        {/* Actions */}
                        <div className="flex justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-700">
                            <Button
                                variant="ghost"
                                onClick={() => setShowRefundModal(false)}
                                disabled={isProcessingRefund}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="danger"
                                icon={RotateCcw}
                                onClick={handleProcessRefund}
                                disabled={isProcessingRefund || calculateRefundTotal() === 0}
                            >
                                {isProcessingRefund ? 'Processing...' : 'Process Refund'}
                            </Button>
                        </div>
                    </div>
                )}
            </Modal>

            {/* Refund Success Modal */}
            <Modal
                isOpen={showRefundSuccess}
                onClose={() => setShowRefundSuccess(false)}
                title=""
                size="sm"
            >
                <div className="text-center py-6">
                    <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <CheckCircle className="w-10 h-10 text-green-600" />
                    </div>
                    <h3 className="text-xl font-bold text-slate-900 dark:text-white mb-2">Refund Processed</h3>
                    <p className="text-slate-600 dark:text-slate-300 mb-4">
                        A refund of {formatCurrency(lastRefundAmount)} has been processed successfully.
                    </p>
                    <Button
                        variant="primary"
                        onClick={() => setShowRefundSuccess(false)}
                        className="w-full"
                    >
                        Done
                    </Button>
                </div>
            </Modal>
        </div>
    );
};
