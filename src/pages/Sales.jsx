import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Card, Input, Button, Modal, Badge, Table, ExportButton, Select } from '@/components/common';
import { Pager } from '@/components/common/Pager';
import { fetchAllRows } from '@/services/export';
import { Receipt } from '@/components/features';
import { Search, Printer, Eye, Calendar, Filter, Download, RotateCcw, AlertTriangle, CheckCircle, TrendingUp, DollarSign, CreditCard, Activity, Lock } from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useUpgradeHint } from '@/hooks/useUpgradeHint';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { generateReceiptData, printReceipt, formatCurrency, formatReceiptDate } from '@/services/receipt';
import { getSaleForRefund, processRefund, previewRefund, refundCashPaidOut, REFUND_REASONS, REFUND_REASON_LABELS } from '@/services/returns';
import { SupervisorApproval } from '@/components/common/SupervisorApproval';
import { needsApproval } from '@/services/approvals';
import { getRefundTill } from '@/services/cashReconciliation';
import { isStoreCredit } from '@/services/sales';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME, customerLabel, customerDetail } from '@/components/common/pickers';
import { sumMoney } from '@/utils/money';
import toast from 'react-hot-toast';

// Sales History pages on the server (GET /sales, /sales/summary)
const PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 300;
// The server's periods (backend/src/services/reportPeriods.js); 'all' has no totals
const PERIOD_FILTERS = [
    { value: 'today', label: 'Today' },
    { value: 'yesterday', label: 'Yesterday' },
    { value: 'week', label: 'Last 7 Days' },
    { value: 'month', label: 'Last 30 Days' },
    { value: 'quarter', label: 'Last 90 Days' },
    { value: 'all', label: 'All Time' },
];
const STATUS_FILTERS = [
    { value: 'all', label: 'All sales' },
    { value: 'completed', label: 'Completed' },
    { value: 'partially_refunded', label: 'Partly refunded' },
    { value: 'refunded', label: 'Refunded' },
];

const NO_TILL_INFO = { status: 'idle', data: null };
// The refund's amounts from the server (POST /returns/preview)
const NO_REFUND_PREVIEW = { status: 'idle', total: 0, lines: {}, error: null };
const REFUND_PREVIEW_DELAY_MS = 250;

// "id=2&id=1": the lines being returned, so the preview is asked again only
// when a quantity changes (not when "Restore to inventory" is ticked)
const refundQuantitiesKey = (items) => items
    .filter((item) => item.quantityToReturn > 0)
    .map((item) => `${item.saleItemId}=${item.quantityToReturn}`)
    .join('&');
const parseRefundQuantities = (key) => key.split('&').filter(Boolean).map((pair) => {
    const [saleItemId, quantity] = pair.split('=');
    return { saleItemId, quantityToReturn: Number(quantity) };
});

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

// The store credit a sale was paid with (its Store Credit tender)
const storeCreditPaid = (sale) =>
    sumMoney((sale?.payments || []).filter((payment) => isStoreCredit(payment.payment_method)).map((payment) => payment.amount));

export const Sales = () => {
    const { userId, branchId, organizationId } = useAuth();
    // On the cloud: another branch's sales, to look at (null: the user's own)
    const listBranch = useListBranch();
    const viewBranch = listBranch.branch;
    const otherBranch = listBranch.otherBranch;
    const { hasSalesRefund, hasCustomers } = useFeatures();
    // Refunds locked: which plan includes them, or that they are switched off
    const refundHint = useUpgradeHint('salesRefund', { active: !hasSalesRefund });
    const [sales, setSales] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [search, setSearch] = useState('');
    const [period, setPeriod] = useState('today');
    const [statusFilter, setStatusFilter] = useState('all');
    const [summary, setSummary] = useState(null);
    const listRequest = useRef(0);
    const summaryRequest = useRef(0);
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
    // Store credit for a sale made without a customer: the customer chosen
    const [refundCustomer, setRefundCustomer] = useState(null);
    const [isProcessingRefund, setIsProcessingRefund] = useState(false);
    const [showRefundSuccess, setShowRefundSuccess] = useState(false);
    const [lastRefundAmount, setLastRefundAmount] = useState(0);
    // The till a cash refund comes out of (GET /cash-sessions/till), so the
    // dialog can warn when none is open and the cash would be in no cash-up
    const [refundTill, setRefundTill] = useState(NO_TILL_INFO);
    const refundTillRequest = useRef(null);
    // What the refund pays back, worked out by the server with discounts
    const [refundPreview, setRefundPreview] = useState(NO_REFUND_PREVIEW);
    const [refundPreviewAttempt, setRefundPreviewAttempt] = useState(0);
    const refundPreviewRequest = useRef(0);
    const refundKey = refundQuantitiesKey(refundItems);
    const refundSaleId = showRefundModal ? refundSale?.id : null;

    // Ask the server what the refund pays back (line and cart discounts,
    // earlier refunds) once the quantities stop changing. The dialog shows
    // its amounts and refunds only when they are up to date.
    useEffect(() => {
        if (!refundSaleId) return undefined;
        const request = ++refundPreviewRequest.current;
        const items = parseRefundQuantities(refundKey);
        if (items.length === 0) {
            setRefundPreview({ status: 'ready', total: 0, lines: {}, error: null });
            return undefined;
        }
        // Keep the last total while loading, for the till notice
        setRefundPreview((previous) => ({ ...previous, status: 'loading', error: null }));
        const timer = setTimeout(async () => {
            try {
                const preview = await previewRefund({ saleId: refundSaleId, items });
                if (refundPreviewRequest.current !== request) return;
                setRefundPreview({ status: 'ready', total: preview.totalRefundAmount, lines: preview.lineAmounts, needsApproval: preview.needsApproval, error: null });
            } catch (error) {
                if (refundPreviewRequest.current !== request) return;
                console.error('Error working out the refund:', error);
                setRefundPreview({ status: 'failed', total: 0, lines: {}, error: error.message || 'The refund amount could not be worked out' });
            }
        }, REFUND_PREVIEW_DELAY_MS);
        return () => clearTimeout(timer);
    }, [refundSaleId, refundKey, refundPreviewAttempt]);
    const refundReady = refundPreview.status === 'ready';
    // Store credit (backend services/storeCredit.js): a sale paid with it is
    // never refunded in cash, and the credit goes to the sale's customer or,
    // for a sale made without one, to the customer chosen here
    const refundSaleCredit = storeCreditPaid(refundSale);
    // Store credit is a customer's: offered only with the plan's Customers
    // feature (a sale paid with it still gets it back through original_method)
    const creditMethods = hasCustomers ? ['store_credit'] : [];
    const refundMethods = refundSaleCredit > 0 ? ['original_method', ...creditMethods] : ['cash', 'original_method', ...creditMethods];
    const refundGivesCredit = refundMethod === 'store_credit' || (refundMethod === 'original_method' && refundSaleCredit > 0);
    const refundNeedsCustomer = refundGivesCredit && Boolean(refundSale) && !refundSale.customer_id;
    const refundCreditGoesTo = refundGivesCredit && refundSale?.customer_id ? (refundSale.customer_name || 'the customer') : null;

    // The search box asks the server once typing pauses
    useEffect(() => {
        const timer = setTimeout(() => {
            const next = searchTerm.trim();
            setSearch((current) => {
                if (current !== next) setPage(1);
                return next;
            });
        }, SEARCH_DELAY_MS);
        return () => clearTimeout(timer);
    }, [searchTerm]);

    // One page of sales from the server (GET /sales pages, searches and
    // filters there). An answer to an older request is ignored.
    const loadList = useCallback(async () => {
        const request = ++listRequest.current;
        setLoading(true);
        try {
            const response = await api.get('/sales', withBranch(viewBranch, {
                page,
                limit: PAGE_SIZE,
                period,
                status: statusFilter === 'all' ? undefined : statusFilter,
                search: search || undefined,
            }));
            if (request !== listRequest.current) return;
            setSales((response.data || []).map((sale) => ({
                ...sale,
                itemCount: sale.item_count || 0,
            })));
            setTotal(Number(response.total) || 0);
        } catch (error) {
            if (request !== listRequest.current) return;
            console.error('Error loading sales:', error);
            toast.error(error.message || 'Failed to load sales');
        } finally {
            if (request === listRequest.current) setLoading(false);
        }
    }, [page, period, statusFilter, search, viewBranch]);

    // The cards: the period's totals by the Reports rules (GET /sales/summary,
    // at most 92 days, so none for "All Time")
    const loadSummary = useCallback(async () => {
        const request = ++summaryRequest.current;
        if (period === 'all') {
            setSummary(null);
            return;
        }
        try {
            const response = await api.get('/sales/summary', withBranch(viewBranch, { period }));
            if (request === summaryRequest.current) setSummary(response.data || null);
        } catch (error) {
            if (request !== summaryRequest.current) return;
            console.error('Error loading the sales totals:', error);
            setSummary(null);
        }
    }, [period, viewBranch]);

    useEffect(() => {
        if (branchId && listBranch.ready) loadList();
    }, [branchId, listBranch.ready, loadList]);

    useEffect(() => {
        if (branchId && listBranch.ready) loadSummary();
    }, [branchId, listBranch.ready, loadSummary]);

    const chooseBranch = (value) => {
        listBranch.setBranch(value);
        setPage(1);
    };

    // After a refund: the sale's status and the totals changed
    const loadSales = () => Promise.all([loadList(), loadSummary()]);

    const choosePeriod = (value) => {
        setPeriod(value);
        setPage(1);
    };

    const chooseStatus = (value) => {
        setStatusFilter(value);
        setPage(1);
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

    // The cards' takings: cash, and every other method together
    const payments = Object.entries(summary?.payments || {});
    const cashTakings = payments.filter(([method]) => method === 'Cash').reduce((sum, [, entry]) => sum + (entry.amount || 0), 0);
    const otherTakings = payments.filter(([method]) => method !== 'Cash').reduce((sum, [, entry]) => sum + (entry.amount || 0), 0);
    const periodLabel = PERIOD_FILTERS.find((filter) => filter.value === period)?.label || '';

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
            // Store credit is not paid out in cash, so a sale paid with it
            // goes back the way it was paid by default
            setRefundMethod(storeCreditPaid(saleData) > 0 ? 'original_method' : 'cash');
            setRefundCustomer(null);
            setRefundPreview(NO_REFUND_PREVIEW);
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

    // A supervisor's approval asked for (refund above Settings' limit)
    const [approvalRequest, setApprovalRequest] = useState(null);

    // Process the refund (approvalId: a supervisor's approval, when needed)
    const handleProcessRefund = async (approvalId) => {
        const approval = typeof approvalId === 'string' ? approvalId : null;
        if (!refundReason) {
            toast.error('Please select a refund reason');
            return;
        }

        const itemsToRefund = refundItems.filter((item) => item.quantityToReturn > 0);
        if (itemsToRefund.length === 0) {
            toast.error('Please select at least one item to refund');
            return;
        }
        // Only refund the amount the dialog shows
        if (!refundReady) return;
        if (refundNeedsCustomer && !refundCustomer) {
            toast.error('Choose the customer who gets the store credit');
            return;
        }
        // Above the limit: the supervisor approves it before it is sent
        if (refundPreview.needsApproval && !approval) {
            setApprovalRequest({ action: 'refund', amount: refundPreview.total });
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
                customerId: refundNeedsCustomer ? refundCustomer?.id : null,
                approvalId: approval,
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

            if (result.storeCredit) {
                toast.success(
                    `${formatCurrency(result.storeCredit.amount)} added to ${result.storeCredit.customer_name}'s store credit (now ${formatCurrency(result.storeCredit.balance)})`,
                    { duration: 8000 }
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
            if (needsApproval(error)) {
                setApprovalRequest({ action: 'refund', amount: refundPreview.total, message: error.message });
                return;
            }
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
                    {/* Another branch's sales are only looked at: refunds are made there */}
                    {row.status === 'completed' && hasSalesRefund && !otherBranch && (
                        <Button
                            size="sm"
                            variant="ghost"
                            icon={RotateCcw}
                            onClick={() => openRefundModal(row.id)}
                            title="Process Refund"
                            className="text-orange-600 hover:text-orange-700 hover:bg-orange-50"
                        />
                    )}
                    {row.status === 'completed' && !hasSalesRefund && !otherBranch && (
                        <Button
                            size="sm"
                            variant="ghost"
                            icon={Lock}
                            onClick={() => toast.error(refundHint.text)}
                            title={refundHint.text}
                            className="text-slate-400 cursor-not-allowed"
                        />
                    )}
                </div>
            ),
        },
    ];

    return (
        <div>
            <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Sales History</h1>
                    <p className="text-slate-600 dark:text-slate-300 mt-1">View and manage your sales transactions</p>
                </div>
                <ListBranchPicker {...listBranch} setBranch={chooseBranch} />
            </div>
            {otherBranch && (
                <div className="mb-6">
                    <OtherBranchNotice branch={otherBranch} what="sales" />
                </div>
            )}

            {/* Summary Cards: the period's totals from the server, by the Reports rules */}
            {summary ? (
                <>
                    <p className="text-sm text-slate-500 dark:text-slate-400 mb-2">
                        {periodLabel}: {summary.own ? 'your sales, and the refunds you gave' : `all sales in ${otherBranch ? otherBranch.name : 'this branch'}`}
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
                        <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
                            <div className="flex items-center gap-3">
                                <div className="p-2 bg-blue-100 dark:bg-blue-800/50 rounded-lg">
                                    <TrendingUp className="w-6 h-6 text-blue-600 dark:text-blue-400" />
                                </div>
                                <div>
                                    <div className="text-blue-600 dark:text-blue-400 text-sm font-medium">Net Sales</div>
                                    <div className="text-2xl font-bold text-blue-900 dark:text-blue-100">
                                        {formatCurrency(summary.netSales || 0)}
                                    </div>
                                    <div className="text-xs text-blue-600 dark:text-blue-400 mt-1">
                                        {summary.transactions || 0} sales
                                        {summary.refunds > 0 && `, ${formatCurrency(summary.refunds)} refunded`}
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
                                    <div className="text-green-600 dark:text-green-400 text-sm font-medium">Cash Taken</div>
                                    <div className="text-2xl font-bold text-green-900 dark:text-green-100">
                                        {formatCurrency(cashTakings)}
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
                                    <div className="text-purple-600 dark:text-purple-400 text-sm font-medium">Card, Mobile and Bank</div>
                                    <div className="text-2xl font-bold text-purple-900 dark:text-purple-100">
                                        {formatCurrency(otherTakings)}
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
                                    <div className="text-orange-600 dark:text-orange-400 text-sm font-medium">Avg. Sale</div>
                                    <div className="text-2xl font-bold text-orange-900 dark:text-orange-100">
                                        {formatCurrency(summary.averageTransaction || 0)}
                                    </div>
                                </div>
                            </div>
                        </Card>
                    </div>
                </>
            ) : period === 'all' ? (
                <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
                    Totals are shown for periods of up to 90 days. Reports has totals for longer periods.
                </p>
            ) : null}

            {/* Filters: the server searches and filters every sale, not only this page */}
            <Card className="mb-6">
                <div className="flex flex-wrap gap-4 items-end">
                    <div className="flex-1 min-w-[200px]">
                        <Input
                            placeholder="Search by receipt number, customer name or phone..."
                            icon={Search}
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                        />
                    </div>
                    <div className="flex gap-2">
                        {PERIOD_FILTERS.map((filter) => (
                            <Button
                                key={filter.value}
                                variant={period === filter.value ? 'primary' : 'outline'}
                                size="sm"
                                onClick={() => choosePeriod(filter.value)}
                            >
                                {filter.label}
                            </Button>
                        ))}
                    </div>
                    <div className="w-44">
                        <Select
                            name="status"
                            options={STATUS_FILTERS}
                            value={statusFilter}
                            onChange={(e) => chooseStatus(e.target.value)}
                        />
                    </div>
                    <ExportButton
                        fetchRows={() =>
                            fetchAllRows('/sales', withBranch(viewBranch, {
                                period,
                                status: statusFilter === 'all' ? undefined : statusFilter,
                                search: search || undefined,
                            }), { mapRow: (sale) => ({ ...sale, itemCount: sale.item_count || 0 }) })
                        }
                        columns={[
                            { key: 'sale_number', header: 'Receipt No.' },
                            { key: 'sale_date', header: 'Date' },
                            { key: 'itemCount', header: 'Items' },
                            { key: 'payment_method', header: 'Payment Method' },
                            { key: 'total_amount', header: 'Total Amount', money: true },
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
                ) : sales.length === 0 ? (
                    <div className="text-center py-12">
                        <Calendar className="w-12 h-12 text-slate-400 mx-auto mb-4" />
                        <p className="text-slate-600 dark:text-slate-300">No sales found</p>
                        <p className="text-sm text-slate-500 mt-1">
                            {search || statusFilter !== 'all'
                                ? `No sales match. Try ${period === 'all' ? 'another search' : 'All Time'}.`
                                : period !== 'all'
                                    ? `No sales in ${periodLabel.toLowerCase()}.`
                                    : 'Complete a sale to see it here'}
                        </p>
                    </div>
                ) : (
                    <>
                        <Table
                            columns={columns}
                            data={sales}
                            emptyMessage="No sales found"
                        />
                        <Pager page={page} limit={PAGE_SIZE} total={total} onPageChange={setPage} disabled={loading} />
                    </>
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
                                                <p className="font-medium text-slate-900 dark:text-white" data-testid="refund-line-amount">
                                                    {item.quantityToReturn === 0
                                                        ? formatCurrency(0)
                                                        : refundReady
                                                            ? formatCurrency(refundPreview.lines[item.saleItemId] || 0)
                                                            : '…'}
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
                                {refundMethods.map((method) => (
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

                        {/* Who gets the store credit */}
                        {refundCreditGoesTo && (
                            <p className="text-sm text-slate-600 dark:text-slate-300" data-testid="refund-credit-to">
                                {refundMethod === 'store_credit'
                                    ? `The refund is added to ${refundCreditGoesTo}'s store credit, to spend at the till.`
                                    : `The store credit part goes back to ${refundCreditGoesTo}'s store credit; the rest goes back the way it was paid.`}
                            </p>
                        )}
                        {refundNeedsCustomer && (
                            <div>
                                <SearchSelect
                                    label="Customer who gets the store credit"
                                    path="/customers"
                                    params={ACTIVE_BY_NAME}
                                    getOptionLabel={customerLabel}
                                    getOptionDetail={customerDetail}
                                    placeholder="Search customers by name or phone..."
                                    value={refundCustomer?.id || ''}
                                    onChange={(e) => setRefundCustomer(e.target.item || null)}
                                    required
                                />
                                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                                    This sale has no customer. Add them on the Customers page first if they are new.
                                </p>
                            </div>
                        )}
                        {refundSaleCredit > 0 && (
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                                This sale was paid with store credit, which is not paid out in cash, so it can't be refunded in cash.
                            </p>
                        )}

                        {/* Where the cash comes from */}
                        <RefundTillNotice
                            info={refundTill}
                            method={refundMethod}
                            refundTotal={refundPreview.total}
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
                                <span className="text-2xl font-bold text-orange-900" data-testid="refund-total">
                                    {refundReady ? formatCurrency(refundPreview.total) : refundPreview.status === 'failed' ? '—' : 'Working out…'}
                                </span>
                            </div>
                            <p className="mt-1 text-xs text-orange-800">
                                What the customer paid for these items, after discounts and earlier refunds.
                            </p>
                            {refundPreview.status === 'failed' && (
                                <div role="alert" className="mt-2 flex items-center justify-between gap-3 text-sm text-red-700">
                                    <span>{refundPreview.error}</span>
                                    <Button size="sm" variant="ghost" onClick={() => setRefundPreviewAttempt((attempt) => attempt + 1)}>
                                        Try again
                                    </Button>
                                </div>
                            )}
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
                                disabled={isProcessingRefund || !refundReady || refundPreview.total === 0 || (refundNeedsCustomer && !refundCustomer)}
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

            <SupervisorApproval
                request={approvalRequest}
                onClose={() => setApprovalRequest(null)}
                onApproved={(approval) => {
                    setApprovalRequest(null);
                    handleProcessRefund(approval.approval_id);
                }}
            />
        </div>
    );
};
