import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card, Input, Button, Modal, Select, Badge } from '@/components/common';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME, customerLabel, customerDetail } from '@/components/common/pickers';
import { POSCart, Receipt, HeldCartsDrawer, OpenCashSessionModal, BatchSelectionModal } from '@/components/features';
import { Search, Scan, CreditCard, Banknote, ScanLine, Volume2, VolumeX, Printer, X, CheckCircle, User, Phone, Plus, Trash2, Split, Download, Loader2, Paperclip } from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { useFeature } from '@/hooks/useFeature';
import { useUpgradeHint } from '@/hooks/useUpgradeHint';
import { FEATURES } from '@/config/features';
import { generateReceiptData, printReceipt, downloadReceiptPDF } from '@/services/receipt';
import { holdCart, getHeldCartsCount, cleanupExpiredCarts } from '@/services/heldCarts';
import { getCurrentSession } from '@/services/cashReconciliation';
import { getRuntimeSettings, clearRuntimeSettingsCache } from '@/services/runtimeSettings';
import { createSale, STORE_CREDIT } from '@/services/sales';
import { SupervisorApproval } from '@/components/common/SupervisorApproval';
import { needsApproval, needsPharmacist } from '@/services/approvals';
import { MedicineClassBadge } from '@/components/features/MedicineClassBadge';
import { ImageViewer } from '@/components/features/ImageViewer';
import { AttachmentImage } from '@/components/features/AttachmentImage';
import { listAttachments } from '@/services/attachments';
import { addCartLine, addCartBatches, setCartLineQuantity, setCartLinePack, removeCartLine, mergeCartLines, getCartTotals, fefoBatchesFor } from '@/utils/cart';
import { packLabel, packPriceCedis, stockInPacks } from '@/utils/packSizes';
import { getPrescription, canDispense, recordedAtAnotherBranch, otherBranchMessage } from '@/services/prescriptions';
import { changeDue, compareMoney, roundMoney, sumMoney } from '@/utils/money';
import toast from 'react-hot-toast';
import { formatCurrency } from '@/utils/money';

// Simple unique ID generator for payment splits
const generateId = () => `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

// Sale refusals that mean the loaded product list (prices, stock, batches) is out of date
const STALE_PRODUCT_ERRORS = new Set(['PRICE_CHANGED', 'BATCH_EXPIRED', 'INSUFFICIENT_STOCK', 'INVENTORY_ERROR']);

// The till's product search (GET /sales/pos-products)
const POS_SEARCH_DELAY_MS = 250;
const POS_SEARCH_RESULTS = 30;

export const POS = () => {
    const { userId, branchId, organizationId, user, hasPermission } = useAuth();
    // The backend refuses discounted sales from users without this permission,
    // and on a plan without Discounts; split payments need Multi-Payment
    const { isEnabled: discountsEnabled } = useFeature(FEATURES.MODULES.DISCOUNTS);
    const { isEnabled: multiPaymentEnabled } = useFeature(FEATURES.MODULES.MULTI_PAYMENT);
    const canApplyDiscount = hasPermission('pos.apply_discount') && discountsEnabled;
    const navigate = useNavigate();
    const { isEnabled: barcodeScanningEnabled, loading: featureLoading } = useFeature(FEATURES.MODULES.BARCODE_SCANNING);
    const barcodeHint = useUpgradeHint(FEATURES.MODULES.BARCODE_SCANNING, { active: !featureLoading && !barcodeScanningEnabled });
    const { isEnabled: cartHoldingEnabled } = useFeature(FEATURES.MODULES.CART_HOLDING);
    // The customer picker (and so paying with store credit) needs the plan's
    // Customers feature: the server refuses /customers without it
    const { isEnabled: customersEnabled } = useFeature(FEATURES.MODULES.CUSTOMERS);
    const [searchTerm, setSearchTerm] = useState('');
    // The products shown: the best sellers, or the server's matches for the
    // search (GET /sales/pos-products; the till never loads the whole catalogue)
    const [products, setProducts] = useState([]);
    const filteredProducts = products;
    const productRequest = useRef(0);
    const [cartItems, setCartItems] = useState([]);
    const [showPaymentModal, setShowPaymentModal] = useState(false);
    const [paymentMethod, setPaymentMethod] = useState('Cash');
    const [amountTendered, setAmountTendered] = useState('');
    const [showManualBarcodeModal, setShowManualBarcodeModal] = useState(false);
    const [manualBarcode, setManualBarcode] = useState('');
    const [soundEnabled, setSoundEnabled] = useState(true);
    const [showReceiptModal, setShowReceiptModal] = useState(false);
    const [receiptData, setReceiptData] = useState(null);
    const [isPrinting, setIsPrinting] = useState(false);
    const [isDownloading, setIsDownloading] = useState(false);
    // Complete Sale in flight: the ref blocks a second call before the re-render disables the button
    const [isSubmitting, setIsSubmitting] = useState(false);
    // An approval asked for: a supervisor's (discount above Settings' limit) or
    // a pharmacist's (POM, controlled or P items); those given, per action,
    // go with the retried sale
    const [approvalRequest, setApprovalRequest] = useState(null);
    const approvalIdsRef = useRef({});
    const submittingRef = useRef(false);
    // One key per checkout, so retrying Complete Sale can't record the sale twice
    const checkoutKeyRef = useRef(null);
    const searchInputRef = useRef(null);

    // Hold cart states
    const [showHoldCartModal, setShowHoldCartModal] = useState(false);
    const [showHeldCartsDrawer, setShowHeldCartsDrawer] = useState(false);
    const [heldCartsCount, setHeldCartsCount] = useState(0);
    const [holdCartLabel, setHoldCartLabel] = useState('');
    const [holdCartPhone, setHoldCartPhone] = useState('');
    const [isHolding, setIsHolding] = useState(false);

    // Mixed payment states
    const [paymentSplits, setPaymentSplits] = useState([]);
    const PAYMENT_METHODS = ['Cash', 'Card', 'Mobile Money', 'Bank Transfer'];

    // The sale's customer (optional): their row from the picker, with their
    // store credit balance. Store Credit is offered only when they have some.
    const [saleCustomer, setSaleCustomer] = useState(null);
    const customerCredit = roundMoney(Number(saleCustomer?.store_credit) || 0);
    const paymentMethods = customerCredit > 0 ? [...PAYMENT_METHODS, STORE_CREDIT] : PAYMENT_METHODS;

    // Cart-level discount
    const [cartDiscount, setCartDiscount] = useState(0);
    const [cartDiscountType, setCartDiscountType] = useState('amount'); // 'amount' or 'percentage'

    // Cash session requirement
    const [showSessionModal, setShowSessionModal] = useState(false);
    const [, setCurrentSession] = useState(null);
    const [, setRequireCashSession] = useState(false);
    const [, setSessionCheckComplete] = useState(false);

    // Batch selection modal
    const [showBatchModal, setShowBatchModal] = useState(false);
    const [selectedProductForBatch, setSelectedProductForBatch] = useState(null);

    // Dispensing a prescription (1.5.0): the Prescriptions page opens the till
    // with ?prescription=<id>. What is left of it goes into the cart (first
    // expiry first) and the sale carries it, so a pharmacist checks it.
    const [searchParams, setSearchParams] = useSearchParams();
    const prescriptionParam = searchParams.get('prescription');
    const [salePrescription, setSalePrescription] = useState(null);

    // Barcode scanner handler. The scanner hook always calls the latest version of this
    // function, and the cart itself only changes through setCartItems(prev => ...).
    const handleBarcodeScanned = (barcode) => {
        // Play beep sound if enabled
        if (soundEnabled) {
            playBeepSound();
        }

        addProductByBarcode(barcode, addToCartByBarcode);
    };

    // Initialize barcode scanner (only if feature is enabled)
    // USB barcode scanners type quickly (10-100ms per char) and end with Enter.
    // Paused while paying or typing a code by hand, so a scan can't change the cart then.
    const {
        isScanning,
        scannerEnabled,
        toggleScanner,
        manualScan
    } = useBarcodeScanner({
        onScan: handleBarcodeScanned,
        minLength: 3,
        maxDelay: 100, // Allow up to 100ms between characters for slower scanners
        enabled: barcodeScanningEnabled && !showPaymentModal && !showManualBarcodeModal,
        preventDefault: true, // The scan's Enter must not also reach the search box or a form
    });

    // Play beep sound for successful scan
    const playBeepSound = () => {
        try {
            const audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const oscillator = audioContext.createOscillator();
            const gainNode = audioContext.createGain();

            oscillator.connect(gainNode);
            gainNode.connect(audioContext.destination);

            oscillator.frequency.value = 1000; // 1000 Hz beep
            oscillator.type = 'sine';
            gainNode.gain.value = 0.3;

            oscillator.start(audioContext.currentTime);
            oscillator.stop(audioContext.currentTime + 0.1); // 100ms beep
        } catch {
            console.log('Audio not supported');
        }
    };

    // The product with this barcode (its own or an extra one) and sellable
    // stock here, asked from the server, then add(product)
    const addProductByBarcode = async (barcode, add) => {
        try {
            const response = await api.get('/sales/pos-products', { barcode });
            const product = response?.data?.[0];
            if (product) {
                add(product);
                return;
            }
        } catch (error) {
            console.error('Error looking up barcode:', error);
        }
        toast.error(`Product not found for barcode: ${barcode}`, {
            icon: '❌',
            duration: 3000,
        });
    };

    // Add to cart (used by barcode scanner) - auto-selects FEFO batch (no batch modal).
    // A pack's own barcode adds one pack, from the first batch that holds a whole one.
    const addToCartByBarcode = (product) => {
        // A scan while the search box has focus also typed the code into it
        if (document.activeElement === searchInputRef.current) {
            setSearchTerm('');
        }
        const pack = product.packs?.find((row) => row.id === product.scanned_pack_id) || null;
        const batch = pack
            ? (product.batches || []).find((row) => Number(row.stock) >= pack.size) || getFEFOBatch(product)
            : getFEFOBatch(product);
        addItemWithBatch(product, batch, 1, pack);
    };

    // Handle manual barcode entry
    const handleManualBarcodeSubmit = () => {
        if (manualBarcode.trim()) {
            manualScan(manualBarcode.trim());
            setManualBarcode('');
            setShowManualBarcodeModal(false);
        }
    };

    // Barcode scanning is locked: which plan includes it, or that it is
    // switched off (from the plans list, never a typed-in plan name)
    const handleUpgradePrompt = () => {
        toast.error(barcodeHint.text, { duration: 5000 });
    };

    // Held carts only with the plan's Cart Holding feature (the server refuses
    // /held-carts without it)
    useEffect(() => {
        if (branchId && cartHoldingEnabled) {
            loadHeldCartsCount();
            // Cleanup expired carts on load
            cleanupExpiredCarts(branchId);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- loadHeldCartsCount is redefined every render
    }, [branchId, cartHoldingEnabled]);

    // Check cash session requirement. The runtime settings are readable by
    // every role (a cashier can't read Settings), and requireCashSession is
    // on only while the plan has Cash Reconciliation, so a till that is
    // required can also be closed. The server enforces the same rule.
    useEffect(() => {
        const checkCashSession = async () => {
            if (!branchId || !organizationId || !user?.id) {
                setSessionCheckComplete(true);
                return;
            }

            let isRequired = false;
            try {
                const runtime = await getRuntimeSettings();
                isRequired = runtime.requireCashSession === true;
            } catch (error) {
                // Selling stays possible; a sale refused for want of a till
                // still opens the till dialog (processPayment)
                console.error('Error checking whether a till must be open:', error);
                toast.error('Could not check whether your till must be open. If your pharmacy requires it, open your till on the Cash Reconciliation page.', { duration: 8000 });
            }
            setRequireCashSession(isRequired);

            // If required, check for current session
            if (isRequired) {
                try {
                    const session = await getCurrentSession(branchId, user.id);
                    setCurrentSession(session);
                    if (!session) {
                        // No session found - show modal
                        setShowSessionModal(true);
                    }
                } catch (error) {
                    console.error('Error checking cash session:', error);
                }
            }

            setSessionCheckComplete(true);
        };

        checkCashSession();
    }, [branchId, organizationId, user?.id]);

    // Load held carts count
    const loadHeldCartsCount = async () => {
        if (!branchId || !cartHoldingEnabled) return;
        try {
            const count = await getHeldCartsCount(branchId);
            setHeldCartsCount(count);
        } catch (error) {
            console.error('Error loading held carts count:', error);
        }
    };

    // Handle cash session modal close
    const handleSessionModalClose = () => {
        setShowSessionModal(false);
        // Redirect to cash reconciliation page
        navigate('/cash-reconciliation');
    };

    // Handle session opened
    const handleSessionOpened = (session) => {
        setCurrentSession(session);
        setShowSessionModal(false);
        toast.success('You can now start selling!');
    };

    // Handle opening hold cart modal
    const handleOpenHoldCartModal = () => {
        if (cartItems.length === 0) {
            toast.error('Cart is empty');
            return;
        }
        setHoldCartLabel('');
        setHoldCartPhone('');
        setShowHoldCartModal(true);
    };

    // Handle holding the cart
    const handleHoldCart = async () => {
        if (cartItems.length === 0) {
            toast.error('Cart is empty');
            return;
        }

        setIsHolding(true);
        try {
            await holdCart(branchId, user.id, cartItems, holdCartLabel, holdCartPhone);
            toast.success(`Cart held${holdCartLabel ? ` for ${holdCartLabel}` : ''}`);
            // A held cart doesn't keep the prescription: dispense it from the Prescriptions page again
            if (salePrescription) toast(`Prescription ${salePrescription.prescription_number} was taken off the cart`);
            setSalePrescription(null);
            setCartItems([]);
            setCartDiscount(0);
            setCartDiscountType('amount');
            setShowHoldCartModal(false);
            setHoldCartLabel('');
            setHoldCartPhone('');
            await loadHeldCartsCount();
        } catch (error) {
            console.error('Error holding cart:', error);
            toast.error(error.message || 'Failed to hold cart');
        } finally {
            setIsHolding(false);
        }
    };

    // Handle restoring a cart: merge into the current cart or replace it
    const handleRestoreCart = (items, merge = false) => {
        setCartItems(prev => (merge ? mergeCartLines(prev, items) : items));
        loadHeldCartsCount();
    };

    // The search runs on the server once typing pauses; an empty search
    // shows the branch's best sellers of the last 30 days
    useEffect(() => {
        if (!branchId) return undefined;
        const timer = setTimeout(() => loadProducts(searchTerm), searchTerm.trim() ? POS_SEARCH_DELAY_MS : 0);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- loadProducts reads only its argument
    }, [searchTerm, branchId]);

    // Ask the server for the products shown (after a sale too: stock and
    // batches changed). An answer to an older request is ignored.
    const loadProducts = async (term = searchTerm) => {
        const id = ++productRequest.current;
        const search = String(term || '').trim();
        try {
            const response = await api.get('/sales/pos-products', search ? { search, limit: POS_SEARCH_RESULTS } : {});
            if (id !== productRequest.current) return;
            setProducts(response?.data || []);
        } catch (error) {
            if (id !== productRequest.current) return;
            console.error('Error loading products:', error);
            toast.error('Failed to load products');
            setProducts([]);
        }
    };

    // Helper to get FEFO batch (First Expiry First Out)
    const getFEFOBatch = (product) => {
        if (!product.batches || product.batches.length === 0) return null;
        // Batches are already sorted by expiry date from backend
        return product.batches[0];
    };

    // Add a product from a batch (or the product itself when batch is null) to the cart,
    // by the unit or in one of its packs. cartItems only picks the message; the update
    // itself runs on the latest cart.
    const addItemWithBatch = (product, batch, quantity = 1, pack = null) => {
        const { status } = addCartLine(cartItems, product, batch, quantity, pack);
        const what = pack ? `${product.name}, ${packLabel(pack)},` : product.name;
        if (status === 'insufficient_stock') {
            toast.error(pack ? `Not enough stock in this batch for a ${packLabel(pack)}` : batch ? 'Insufficient stock in this batch' : 'Insufficient stock');
            return;
        }
        setCartItems(prev => addCartLine(prev, product, batch, quantity, pack).items);
        toast.success(status === 'increased' ? `Increased ${what} quantity` : `Added ${what} to cart`);
    };

    // Sell a cart line in another unit (the product's smallest unit, or one of its packs)
    const changeLinePack = (index, packId) => {
        const line = cartItems[index];
        const pack = line?.packs?.find((row) => row.id === packId) || null;
        const { status } = setCartLinePack(cartItems, index, pack);
        if (status === 'insufficient_stock') {
            toast.error(`Not enough stock in batch ${line?.batch_number} for ${line?.quantity} x ${pack ? packLabel(pack) : 'that unit'}`);
            return;
        }
        setCartItems(prev => setCartLinePack(prev, index, pack).items);
    };

    // Handle batch selection from modal: add every selected batch in one update
    const handleBatchSelect = (selectedBatches) => {
        const product = selectedProductForBatch;
        if (!product || selectedBatches.length === 0) return;

        const { added, rejected } = addCartBatches(cartItems, product, selectedBatches);
        setCartItems(prev => addCartBatches(prev, product, selectedBatches).items);
        if (added.length > 0) {
            toast.success(`Added ${product.name} to cart${added.length > 1 ? ` (${added.length} batches)` : ''}`);
        }
        if (rejected.length > 0) {
            toast.error(`Insufficient stock in batch ${rejected.map(b => b.batch_number).join(', ')}`);
        }
        setSelectedProductForBatch(null);
    };

    const addToCart = (product) => {
        // Check if product has multiple batches
        if (product.batches && product.batches.length > 1) {
            // Show batch selection modal
            setSelectedProductForBatch(product);
            setShowBatchModal(true);
            return;
        }

        // Single batch or no batch info - use FEFO batch or product directly
        addItemWithBatch(product, getFEFOBatch(product), 1);
    };

    // Put what is left of a prescription into the cart (it replaces the cart:
    // the till opens empty from the Prescriptions page)
    const loadPrescriptionIntoCart = async (prescriptionId) => {
        try {
            const prescription = await getPrescription(prescriptionId);
            if (!prescription) {
                toast.error('That prescription no longer exists');
                return;
            }
            // Dispensed only at the branch that recorded it (owner's decision)
            if (recordedAtAnotherBranch(prescription, branchId)) {
                toast.error(otherBranchMessage(prescription), { duration: 8000 });
                return;
            }
            if (!canDispense(prescription)) {
                toast.error(prescription.is_expired
                    ? `Prescription ${prescription.prescription_number} is past its valid-until date`
                    : `Prescription ${prescription.prescription_number} is ${prescription.status}: nothing to dispense`);
                return;
            }
            // Items of the same product add up
            const left = new Map();
            for (const item of prescription.items.filter((row) => row.quantity_left > 0)) {
                left.set(item.product_id, { name: item.product_name, quantity: (left.get(item.product_id)?.quantity || 0) + item.quantity_left });
            }
            const response = await api.get('/sales/pos-products', { ids: [...left.keys()].join(',') });
            const found = new Map((response?.data || []).map((product) => [product.id, product]));
            let cart = [];
            const short = [];
            for (const [productId, { name, quantity }] of left) {
                const product = found.get(productId);
                const picked = product ? fefoBatchesFor(product, quantity) : { batches: [], short: quantity };
                if (product && picked.batches.length) cart = addCartBatches(cart, product, picked.batches).items;
                if (picked.short > 0) short.push(`${name} (${picked.short} short)`);
            }
            setCartItems(cart);
            setSalePrescription({
                id: prescription.id,
                prescription_number: prescription.prescription_number,
                patient: prescription.customer_name || prescription.patient_name || null,
                customer_id: prescription.customer_id || null,
                scan_count: Number(prescription.scan_count) || 0,
            });
            toast.success(`Prescription ${prescription.prescription_number} is in the cart`);
            if (short.length) toast.error(`Not enough sellable stock: ${short.join(', ')}`, { duration: 8000 });
        } catch (error) {
            toast.error(error.message || 'Failed to load the prescription');
        }
    };

    // The prescription's scanned pages, opened from the chip (1.5.0)
    const [scanPages, setScanPages] = useState(null);
    const openPrescriptionScan = async () => {
        try {
            const pages = await listAttachments('prescription', salePrescription.id);
            if (!pages.length) {
                toast.error('This prescription has no scan any more');
                return;
            }
            setScanPages(pages);
        } catch (error) {
            toast.error(error.message || 'Could not open the scan');
        }
    };

    // The prescription being loaded (StrictMode runs the effect twice in development)
    const loadingPrescriptionRef = useRef(null);
    useEffect(() => {
        if (!prescriptionParam) {
            loadingPrescriptionRef.current = null;
            return;
        }
        if (!branchId || loadingPrescriptionRef.current === prescriptionParam) return;
        loadingPrescriptionRef.current = prescriptionParam;
        // Once only: a refresh or going back must not add it again
        setSearchParams({}, { replace: true });
        loadPrescriptionIntoCart(prescriptionParam);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- runs for each prescription opened
    }, [prescriptionParam, branchId]);

    // The prescription's patient becomes the sale's customer (with the plan's Customers feature)
    useEffect(() => {
        const customerId = salePrescription?.customer_id;
        if (!customerId || !customersEnabled) return undefined;
        let current = true;
        api.get(`/customers/${customerId}`)
            .then((response) => { if (current && response?.data) setSaleCustomer(response.data); })
            .catch(() => {});
        return () => { current = false; };
    }, [salePrescription?.customer_id, customersEnabled]);

    const updateQuantity = (index, newQuantity) => {
        const { status } = setCartLineQuantity(cartItems, index, newQuantity);
        if (status === 'insufficient_stock') {
            toast.error('Insufficient stock');
            return;
        }
        setCartItems(prev => setCartLineQuantity(prev, index, newQuantity).items);
        if (status === 'removed') {
            toast.success('Item removed from cart');
        }
    };

    const removeItem = (index) => {
        setCartItems(prev => removeCartLine(prev, index));
        toast.success('Item removed from cart');
    };

    const handleCheckout = () => {
        if (cartItems.length === 0) {
        toast.error('Cart is empty');
        return;
        }
        // Reset payment states
        setPaymentMethod('Cash');
        setAmountTendered('');
        setPaymentSplits([]);
        checkoutKeyRef.current = globalThis.crypto?.randomUUID?.() ?? generateId();
        setShowPaymentModal(true);
    };

    // Choosing another customer (or none): Store Credit stays only if they have some
    const handleCustomerChange = (e) => {
        const customer = e.target.item || null;
        setSaleCustomer(customer);
        if ((Number(customer?.store_credit) || 0) > 0) return;
        if (paymentMethod === STORE_CREDIT) setPaymentMethod('Cash');
        setPaymentSplits(splits => {
            if (!splits.some(s => s.method === STORE_CREDIT)) return splits;
            const free = PAYMENT_METHODS.filter(m => !splits.some(s => s.method === m));
            return splits.map(s => (s.method === STORE_CREDIT ? { ...s, method: free[0] } : s));
        });
    };

    // Mixed payment helpers
    const addPaymentSplit = () => {
        const usedMethods = paymentSplits.map(s => s.method);
        const availableMethods = paymentMethods.filter(m => !usedMethods.includes(m));

        if (availableMethods.length === 0) {
            toast.error('All payment methods already added');
            return;
        }

        setPaymentSplits([
            ...paymentSplits,
            { id: generateId(), method: availableMethods[0], amount: '' }
        ]);
    };

    const removePaymentSplit = (splitId) => {
        setPaymentSplits(paymentSplits.filter(s => s.id !== splitId));
    };

    const updatePaymentSplit = (splitId, field, value) => {
        setPaymentSplits(paymentSplits.map(s =>
            s.id === splitId ? { ...s, [field]: value } : s
        ));
    };

    // Totals, change and tender checks are all to the pesewa (see utils/money)
    const { subtotal, discountAmount, total } = getCartTotals(
        cartItems,
        canApplyDiscount ? cartDiscount : 0,
        cartDiscountType
    );
    const change = changeDue(amountTendered, total); // null until the tender covers the total
    const splitTotal = sumMoney(paymentSplits.map(s => s.amount));
    const remainingAmount = roundMoney(total - splitTotal);
    const splitsBalanced = compareMoney(splitTotal, total) === 0;
    const isMixedPaymentValid = paymentSplits.length >= 2 && splitsBalanced &&
        paymentSplits.every(s => parseFloat(s.amount) > 0);
    // Store credit asked for: never more than the customer has
    const creditAsked = paymentMethod === STORE_CREDIT
        ? total
        : paymentMethod === 'Mixed'
            ? roundMoney(paymentSplits.find(s => s.method === STORE_CREDIT)?.amount || 0)
            : 0;
    const creditShort = creditAsked > 0 && compareMoney(creditAsked, customerCredit) > 0;

    // The approvals given so far (approvalIdsRef) go with the sale
    const processPayment = async () => {
        // A second click (or Enter) while the sale is being saved must not create another sale
        if (submittingRef.current) return;

        // Validate based on payment type
        if (paymentMethod === 'Mixed') {
            if (!isMixedPaymentValid) {
                toast.error('Split payments must add up to the total amount');
                return;
            }
        } else if (paymentMethod === 'Cash' && change === null) {
            toast.error('Amount tendered is less than total');
            return;
        }
        if (creditShort) {
            toast.error(`${saleCustomer?.full_name || 'The customer'} has only ${formatCurrency(customerCredit)} of store credit`);
            return;
        }

        submittingRef.current = true;
        setIsSubmitting(true);
        try {
            // Determine payment method display for mixed payments
            const displayPaymentMethod = paymentMethod === 'Mixed'
                ? 'Mixed (' + paymentSplits.map(s => s.method).join(', ') + ')'
                : paymentMethod;

            // Calculate cash tendered and change for mixed payments with cash component
            let cashTendered = 0;
            let changeAmount = 0;
            if (paymentMethod === 'Mixed') {
                const cashSplit = paymentSplits.find(s => s.method === 'Cash');
                cashTendered = cashSplit ? roundMoney(cashSplit.amount) : 0;
            } else if (paymentMethod === 'Cash') {
                cashTendered = roundMoney(amountTendered);
                changeAmount = change;
            }

            // Create sale using service (includes audit logging); the backend
            // gives the sale its number
            const { id: saleId } = await createSale({
                customerId: saleCustomer?.id || null,
                branchId,
                organizationId,
                userId,
                subtotal,
                discountAmount,
                totalAmount: total,
                paymentMethod: displayPaymentMethod,
                isMixedPayment: paymentMethod === 'Mixed',
                amountTendered: cashTendered || total,
                changeAmount,
                items: cartItems,
                paymentSplits: paymentSplits.map(s => ({ ...s, amount: roundMoney(s.amount) })),
                idempotencyKey: checkoutKeyRef.current,
                approvalId: approvalIdsRef.current.discount,
                pharmacistApprovalId: approvalIdsRef.current.pharmacist,
                prescriptionId: salePrescription?.id,
            });
            approvalIdsRef.current = {};

            // Generate receipt data
            try {
                const receipt = await generateReceiptData(saleId, organizationId);
                setReceiptData(receipt);
                setShowReceiptModal(true);
            } catch (receiptError) {
                console.error('Error generating receipt:', receiptError);
            }

            toast.success('Sale completed successfully!');
            setCartItems([]);
            setCartDiscount(0);
            setCartDiscountType('amount');
            setShowPaymentModal(false);
            setAmountTendered('');
            setPaymentSplits([]);
            setSaleCustomer(null);
            setSalePrescription(null);
            loadProducts();
        } catch (error) {
            console.error('Error processing payment:', error);
            // POM, controlled or P items without a pharmacist: one approves it here
            if (needsPharmacist(error)) {
                setApprovalRequest({ action: 'pharmacist', amount: subtotal, message: error.message });
                return;
            }
            // A discount above Settings' limit: a supervisor approves it here
            if (needsApproval(error)) {
                setApprovalRequest({ action: 'discount', amount: discountAmount, message: error.message });
                return;
            }
            // The backend explains refusals in plain words (expired batch, not
            // enough stock, price changed, payments don't add up...)
            toast.error(
                error.code
                    ? error.message
                    : 'Could not reach the Adurofie data service. Please try again.',
                { duration: 8000 }
            );
            // Prices, stock or batches changed since the products were loaded
            if (STALE_PRODUCT_ERRORS.has(error.code)) {
                loadProducts();
            }
            // The pharmacy requires an open till (perhaps switched on since this
            // page loaded): ask for it, unless the user's till is open elsewhere
            if (error.code === 'CASH_SESSION_REQUIRED') {
                clearRuntimeSettingsCache();
                setRequireCashSession(true);
                setShowPaymentModal(false);
                const session = await getCurrentSession(branchId, user?.id).catch(() => null);
                setCurrentSession(session);
                if (!session) setShowSessionModal(true);
            }
        } finally {
            submittingRef.current = false;
            setIsSubmitting(false);
        }
    };

    // Handle print receipt: saved receipt printer, else the print dialog
    const handlePrintReceipt = async () => {
        if (!receiptData) return;
        setIsPrinting(true);
        try {
            const result = await printReceipt(receiptData);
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

    // Handle download receipt as PDF
    const handleDownloadReceiptPDF = async () => {
        setIsDownloading(true);
        try {
            const saleNumber = receiptData?.sale?.sale_number || 'receipt';
            await downloadReceiptPDF('receipt-content', saleNumber);
            toast.success('Receipt downloaded as PDF');
        } catch (error) {
            console.error('PDF download error:', error);
            toast.error('Failed to download PDF');
        } finally {
            setIsDownloading(false);
        }
    };

    // Close receipt modal
    const closeReceiptModal = () => {
        setShowReceiptModal(false);
        setReceiptData(null);
    };

    return (
        <div>
            <div className="mb-6">
                <div className="flex justify-between items-start">
                    <div>
                        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Point of Sale</h1>
                        <p className="text-slate-600 dark:text-slate-300 mt-1">Scan or search for products to add to cart</p>
                    </div>
                    {/* Scanner Status Indicator */}
                    <div className="flex items-center gap-3">
                        {barcodeScanningEnabled && (
                            <button
                                onClick={() => setSoundEnabled(!soundEnabled)}
                                className={`p-2 rounded-lg transition-colors ${
                                    soundEnabled
                                        ? 'bg-blue-100 text-blue-600 hover:bg-blue-200'
                                        : 'bg-slate-100 text-slate-400 hover:bg-slate-200'
                                }`}
                                title={soundEnabled ? 'Sound enabled' : 'Sound disabled'}
                            >
                                {soundEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
                            </button>
                        )}
                        {barcodeScanningEnabled ? (
                            <div className={`flex items-center gap-2 px-3 py-2 rounded-lg ${
                                scannerEnabled
                                    ? 'bg-green-100 text-green-700'
                                    : 'bg-slate-100 text-slate-500'
                            }`}>
                                <div className={`w-2 h-2 rounded-full ${
                                    isScanning
                                        ? 'bg-yellow-500 animate-pulse'
                                        : scannerEnabled
                                            ? 'bg-green-500'
                                            : 'bg-slate-400'
                                }`} />
                                <span className="text-sm font-medium">
                                    {isScanning
                                        ? 'Scanning...'
                                        : scannerEnabled
                                            ? 'Scanner Ready'
                                            : 'Scanner Off'
                                    }
                                </span>
                            </div>
                        ) : (
                            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-700">
                                <span className="text-sm font-medium">
                                    Barcode Scanning Not Available
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Products Section */}
                <div className="lg:col-span-2 space-y-6">
                <Card>
                    <div className="flex gap-3 mb-6">
                    <div className="flex-1">
                        <Input
                        ref={searchInputRef}
                        placeholder="Search by name, barcode..."
                        icon={Search}
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && searchTerm.trim()) {
                                // A code typed by hand: the product with that barcode, if any
                                const code = searchTerm.trim();
                                api.get('/sales/pos-products', { barcode: code })
                                    .then((response) => {
                                        const product = response?.data?.[0];
                                        if (product) {
                                            addToCart(product);
                                            setSearchTerm('');
                                        }
                                    })
                                    .catch(() => {});
                            }
                        }}
                        />
                    </div>
                    <Button
                        variant={scannerEnabled ? "primary" : "outline"}
                        icon={ScanLine}
                        onClick={() => {
                            if (!barcodeScanningEnabled) {
                                handleUpgradePrompt();
                            } else {
                                toggleScanner();
                            }
                        }}
                        // Locked: still clickable, so a click shows which plan has it
                        // (the common Button doesn't show a title, and a touch screen has no hover)
                        disabled={featureLoading}
                        className={!barcodeScanningEnabled ? 'opacity-50' : ''}
                        title={
                            !barcodeScanningEnabled
                                ? barcodeHint.text
                                : scannerEnabled
                                    ? 'Disable scanner'
                                    : 'Enable scanner'
                        }
                    >
                        {scannerEnabled ? 'Scanner On' : 'Scanner Off'}
                    </Button>
                    <Button
                        variant="outline"
                        icon={Scan}
                        onClick={() => {
                            if (!barcodeScanningEnabled) {
                                handleUpgradePrompt();
                            } else {
                                setShowManualBarcodeModal(true);
                            }
                        }}
                        disabled={featureLoading}
                        className={!barcodeScanningEnabled ? 'opacity-50' : ''}
                        title={
                            !barcodeScanningEnabled
                                ? barcodeHint.text
                                : 'Enter barcode manually'
                        }
                    >
                        Manual
                    </Button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[600px] overflow-y-auto">
                    {filteredProducts.length === 0 ? (
                        <div className="col-span-2 text-center py-12">
                        <p className="text-slate-500">No products found</p>
                        </div>
                    ) : (
                        filteredProducts.map((product) => (
                        <div
                            key={product.id}
                            onClick={() => addToCart(product)}
                            className="border border-slate-200 dark:border-slate-700 rounded-lg p-4 hover:border-blue-500 hover:shadow-md transition-all cursor-pointer"
                        >
                            <div className="flex justify-between items-start mb-2 gap-3">
                            {/* Its photo (1.5.0): look-alike packs told apart */}
                            {product.photo && (
                                <AttachmentImage attachment={product.photo} thumbnail alt="" className="h-12 w-12 flex-shrink-0 rounded-md object-cover border border-slate-200 dark:border-slate-700" />
                            )}
                            <div className="flex-1">
                                <h4 className="font-semibold text-slate-900 dark:text-white">{product.name} <MedicineClassBadge product={product} /></h4>
                                {product.generic_name && (
                                <p className="text-sm text-slate-500">{product.generic_name}</p>
                                )}
                            </div>
                            <Badge variant={product.stock > 10 ? 'success' : 'warning'}>
                                {product.stock} left
                            </Badge>
                            </div>
                            {/* Pack sizes: the stock in packs, and each pack's price (first batch) */}
                            {product.packs?.length > 0 && (
                                <div className="text-xs text-slate-500 dark:text-slate-400 space-y-0.5" data-testid="product-packs">
                                    <p>In packs: {stockInPacks(product.stock, product)}</p>
                                    <p>
                                        {product.packs.map((pack) => `${packLabel(pack)} ${formatCurrency(packPriceCedis(product.price, pack))}`).join(' · ')}
                                    </p>
                                </div>
                            )}
                            <div className="flex justify-between items-center mt-3">
                            <span className="text-lg font-bold text-blue-600">
                                {formatCurrency(product.price)}
                                {product.packs?.length > 0 && (
                                    <span className="ml-1 text-xs font-normal text-slate-500">each</span>
                                )}
                            </span>
                            <Button size="sm" variant="primary">Add</Button>
                            </div>
                        </div>
                        ))
                    )}
                    </div>
                </Card>
                </div>

                {/* Cart Section */}
                <div>
                {salePrescription && (
                    <div className="mb-3 p-3 rounded-lg border border-blue-200 bg-blue-50 dark:bg-blue-900/30 dark:border-blue-800 flex items-start justify-between gap-2" data-testid="sale-prescription">
                        <div className="text-sm">
                            <p className="font-medium text-blue-900 dark:text-blue-100">
                                Dispensing prescription {salePrescription.prescription_number}
                                {salePrescription.patient ? ` for ${salePrescription.patient}` : ''}
                            </p>
                            <p className="text-blue-700 dark:text-blue-200">
                                A pharmacist checks it{hasPermission('prescriptions.dispense') ? ': you, at this sale' : ' at payment'}. Only what is left on the prescription can be sold against it.
                            </p>
                            {/* The paper prescription, to check against what is sold */}
                            {salePrescription.scan_count > 0 && (
                                <Button size="sm" variant="secondary" icon={Paperclip} className="mt-2" onClick={openPrescriptionScan}>
                                    View Scan{salePrescription.scan_count > 1 ? ` (${salePrescription.scan_count} pages)` : ''}
                                </Button>
                            )}
                        </div>
                        <Button size="sm" variant="ghost" icon={X} onClick={() => setSalePrescription(null)} title="Sell without the prescription" />
                    </div>
                )}
                <POSCart
                    items={cartItems}
                    onUpdateQuantity={updateQuantity}
                    onChangePack={changeLinePack}
                    onRemoveItem={removeItem}
                    onCheckout={handleCheckout}
                    onHoldCart={cartHoldingEnabled ? handleOpenHoldCartModal : null}
                    onViewHeldCarts={cartHoldingEnabled ? () => setShowHeldCartsDrawer(true) : null}
                    heldCartsCount={cartHoldingEnabled ? heldCartsCount : 0}
                />
                </div>
            </div>

            {/* Payment Modal */}
            <Modal
                isOpen={showPaymentModal}
                onClose={() => !isSubmitting && setShowPaymentModal(false)}
                title="Process Payment"
                size="md"
            >
                <div className="space-y-4">
                {/* Cart Discount Section (only for users allowed to discount) */}
                {canApplyDiscount && (
                <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-lg border border-slate-200 dark:border-slate-700">
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                        Cart Discount (Optional)
                    </label>
                    <div className="flex gap-2">
                        <Select
                            value={cartDiscountType}
                            onChange={(e) => setCartDiscountType(e.target.value)}
                            options={[
                                { value: 'amount', label: 'Amount' },
                                { value: 'percentage', label: 'Percentage' },
                            ]}
                            className="w-32"
                        />
                        <Input
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder={cartDiscountType === 'percentage' ? '0' : '0.00'}
                            value={cartDiscount}
                            onChange={(e) => setCartDiscount(e.target.value)}
                        />
                    </div>
                </div>
                )}

                {/* Total Summary */}
                <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-lg">
                    <div className="space-y-2">
                        <div className="flex justify-between items-center">
                            <span>Subtotal:</span>
                            <span>{formatCurrency(subtotal)}</span>
                        </div>
                        {discountAmount > 0 && (
                            <div className="flex justify-between items-center text-green-600">
                                <span>Discount:</span>
                                <span>-{formatCurrency(discountAmount)}</span>
                            </div>
                        )}
                        <div className="flex justify-between items-center text-lg font-bold border-t pt-2">
                            <span>Total Amount:</span>
                            <span className="text-blue-600">{formatCurrency(total)}</span>
                        </div>
                    </div>
                </div>

                {/* The customer (optional): needed to pay with their store credit */}
                {customersEnabled && (
                <div>
                    <SearchSelect
                        label="Customer (optional)"
                        path="/customers"
                        params={ACTIVE_BY_NAME}
                        getOptionLabel={customerLabel}
                        getOptionDetail={customerDetail}
                        placeholder="Search customers by name or phone..."
                        value={saleCustomer?.id || ''}
                        onChange={handleCustomerChange}
                    />
                    {saleCustomer && (
                        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300" data-testid="customer-credit">
                            {customerCredit > 0
                                ? `Store credit available: ${formatCurrency(customerCredit)}`
                                : 'No store credit'}
                        </p>
                    )}
                    {saleCustomer?.allergies && (
                        <div role="alert" data-testid="customer-allergies" className="mt-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-900/20 dark:text-red-100">
                            <span className="font-semibold">Allergies: </span>
                            {saleCustomer.allergies}. Check the items before completing the sale.
                        </div>
                    )}
                </div>
                )}

                <Select
                    label="Payment Method"
                    value={paymentMethod}
                    onChange={(e) => {
                        setPaymentMethod(e.target.value);
                        if (e.target.value === 'Mixed' && paymentSplits.length === 0) {
                            // Initialize with two empty splits
                            setPaymentSplits([
                                { id: generateId(), method: 'Cash', amount: '' },
                                { id: generateId(), method: 'Card', amount: '' },
                            ]);
                        }
                    }}
                    options={[
                    { value: 'Cash', label: 'Cash' },
                    { value: 'Card', label: 'Card' },
                    { value: 'Mobile Money', label: 'Mobile Money' },
                    { value: 'Bank Transfer', label: 'Bank Transfer' },
                    ...(customerCredit > 0 ? [{ value: STORE_CREDIT, label: 'Store Credit' }] : []),
                    ...(multiPaymentEnabled ? [{ value: 'Mixed', label: 'Split Payment (Multiple Methods)' }] : []),
                    ]}
                />

                {creditShort && (
                    <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100">
                        {saleCustomer?.full_name} has {formatCurrency(customerCredit)} of store credit, less than {formatCurrency(creditAsked)}.
                        {paymentMethod === STORE_CREDIT && multiPaymentEnabled ? ' Use Split Payment to pay the rest another way.' : ''}
                    </div>
                )}

                {paymentMethod === 'Cash' && (
                    <>
                    <Input
                        label="Amount Tendered"
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={amountTendered}
                        onChange={(e) => setAmountTendered(e.target.value)}
                        icon={Banknote}
                    />
                    {change !== null && (
                        <div className="bg-green-50 p-4 rounded-lg border border-green-200">
                        <div className="flex justify-between items-center">
                            <span className="font-medium text-green-900">Change:</span>
                            <span className="text-xl font-bold text-green-600">
                            {formatCurrency(change)}
                            </span>
                        </div>
                        </div>
                    )}
                    </>
                )}

                {paymentMethod === 'Mixed' && (
                    <div className="space-y-3">
                        <div className="flex items-center justify-between">
                            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">Payment Splits</label>
                            {paymentSplits.length < paymentMethods.length && (
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    icon={Plus}
                                    onClick={addPaymentSplit}
                                >
                                    Add Method
                                </Button>
                            )}
                        </div>

                        {paymentSplits.map((split) => (
                            <div key={split.id} className="flex items-center gap-2">
                                <div className="flex-1">
                                    <Select
                                        value={split.method}
                                        onChange={(e) => updatePaymentSplit(split.id, 'method', e.target.value)}
                                        options={paymentMethods
                                            .filter(m => m === split.method || !paymentSplits.some(s => s.id !== split.id && s.method === m))
                                            .map(m => ({ value: m, label: m }))
                                        }
                                    />
                                </div>
                                <div className="flex-1">
                                    <div className="relative">
                                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-sm">GHS</span>
                                        <input
                                            type="number"
                                            step="0.01"
                                            min="0"
                                            placeholder="0.00"
                                            value={split.amount}
                                            onChange={(e) => updatePaymentSplit(split.id, 'amount', e.target.value)}
                                            className="w-full pl-12 pr-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                        />
                                    </div>
                                </div>
                                {paymentSplits.length > 2 && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        icon={Trash2}
                                        onClick={() => removePaymentSplit(split.id)}
                                        className="text-red-500 hover:text-red-600 hover:bg-red-50"
                                    />
                                )}
                            </div>
                        ))}

                        {/* Split Summary */}
                        <div className={`p-3 rounded-lg border ${
                            splitsBalanced
                                ? 'bg-green-50 border-green-200'
                                : remainingAmount > 0
                                    ? 'bg-yellow-50 border-yellow-200'
                                    : 'bg-red-50 border-red-200'
                        }`}>
                            <div className="flex justify-between text-sm mb-1">
                                <span>Total Entered:</span>
                                <span className="font-medium">{formatCurrency(splitTotal)}</span>
                            </div>
                            <div className="flex justify-between text-sm">
                                <span>{remainingAmount > 0 ? 'Remaining:' : 'Overpaid:'}</span>
                                <span className={`font-bold ${
                                    splitsBalanced
                                        ? 'text-green-600'
                                        : remainingAmount > 0
                                            ? 'text-yellow-600'
                                            : 'text-red-600'
                                }`}>
                                    {formatCurrency(Math.abs(remainingAmount))}
                                </span>
                            </div>
                            {splitsBalanced && (
                                <div className="flex items-center gap-1 mt-2 text-green-700 text-sm">
                                    <CheckCircle className="w-4 h-4" />
                                    <span>Amounts balanced</span>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                <div className="flex justify-end space-x-3 pt-4">
                    <Button variant="ghost" onClick={() => setShowPaymentModal(false)} disabled={isSubmitting}>
                    Cancel
                    </Button>
                    <Button
                    variant="primary"
                    icon={isSubmitting ? undefined : paymentMethod === 'Mixed' ? Split : CreditCard}
                    onClick={processPayment}
                    disabled={
                        isSubmitting ||
                        (paymentMethod === 'Cash' && change === null) ||
                        (paymentMethod === 'Mixed' && !isMixedPaymentValid) ||
                        creditShort
                    }
                    >
                    {isSubmitting ? (
                        <>
                            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            Processing...
                        </>
                    ) : 'Complete Sale'}
                    </Button>
                </div>
                </div>
            </Modal>

            {/* Manual Barcode Entry Modal */}
            <Modal
                isOpen={showManualBarcodeModal}
                onClose={() => {
                    setShowManualBarcodeModal(false);
                    setManualBarcode('');
                }}
                title="Enter Barcode Manually"
                size="sm"
            >
                <div className="space-y-4">
                    <p className="text-slate-600 dark:text-slate-300 text-sm">
                        Enter the product barcode manually if your scanner isn't working or you need to type it in.
                    </p>
                    <Input
                        label="Barcode"
                        placeholder="Enter barcode..."
                        value={manualBarcode}
                        onChange={(e) => setManualBarcode(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                handleManualBarcodeSubmit();
                            }
                        }}
                        icon={ScanLine}
                        autoFocus
                    />
                    <div className="flex justify-end space-x-3 pt-2">
                        <Button
                            variant="ghost"
                            onClick={() => {
                                setShowManualBarcodeModal(false);
                                setManualBarcode('');
                            }}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            icon={Search}
                            onClick={handleManualBarcodeSubmit}
                            disabled={!manualBarcode.trim()}
                        >
                            Find Product
                        </Button>
                    </div>
                </div>
            </Modal>

            {/* Receipt Modal */}
            <Modal
                isOpen={showReceiptModal}
                onClose={closeReceiptModal}
                title=""
                size="md"
            >
                <div className="space-y-4">
                    {/* Success Header */}
                    <div className="text-center pb-4 border-b border-slate-200 dark:border-slate-700">
                        <div className="mx-auto w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mb-3">
                            <CheckCircle className="w-10 h-10 text-green-600" />
                        </div>
                        <h3 className="text-xl font-bold text-slate-900 dark:text-white">Sale Complete!</h3>
                        <p className="text-slate-500 mt-1">Transaction processed successfully</p>
                    </div>

                    {/* Receipt Preview */}
                    <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 max-h-[400px] overflow-y-auto">
                        <Receipt receiptData={receiptData} />
                    </div>

                    {/* Actions */}
                    <div className="flex justify-between items-center pt-4 border-t border-slate-200 dark:border-slate-700">
                        <Button
                            variant="ghost"
                            icon={X}
                            onClick={closeReceiptModal}
                        >
                            Close
                        </Button>
                        <div className="flex gap-2">
                            <Button
                                variant="secondary"
                                icon={Download}
                                onClick={handleDownloadReceiptPDF}
                                disabled={isDownloading}
                            >
                                {isDownloading ? 'Downloading...' : 'Download PDF'}
                            </Button>
                            <Button
                                variant="primary"
                                icon={Printer}
                                onClick={handlePrintReceipt}
                                disabled={isPrinting}
                            >
                                {isPrinting ? 'Printing...' : 'Print Receipt'}
                            </Button>
                        </div>
                    </div>
                </div>
            </Modal>

            {/* Hold Cart Modal */}
            <Modal
                isOpen={showHoldCartModal}
                onClose={() => {
                    setShowHoldCartModal(false);
                    setHoldCartLabel('');
                    setHoldCartPhone('');
                }}
                title="Hold Cart"
                size="sm"
            >
                <div className="space-y-4">
                    <p className="text-slate-600 dark:text-slate-300 text-sm">
                        Save this cart temporarily and serve other customers. You can retrieve it later.
                    </p>

                    {/* Cart Summary */}
                    <div className="bg-slate-50 dark:bg-slate-700 p-4 rounded-lg">
                        <div className="flex justify-between items-center">
                            <span className="text-slate-600 dark:text-slate-300">Items in cart</span>
                            <span className="font-medium text-slate-900 dark:text-white">
                                {cartItems.reduce((sum, item) => sum + item.quantity, 0)} items
                            </span>
                        </div>
                        <div className="flex justify-between items-center mt-2">
                            <span className="text-slate-600 dark:text-slate-300">Total</span>
                            <span className="font-bold text-blue-600">
                                {formatCurrency(subtotal)}
                            </span>
                        </div>
                    </div>

                    <Input
                        label="Customer Name (optional)"
                        placeholder="e.g., Mrs. Mensah"
                        value={holdCartLabel}
                        onChange={(e) => setHoldCartLabel(e.target.value)}
                        icon={User}
                        autoFocus
                    />

                    <Input
                        label="Phone Number (optional)"
                        placeholder="e.g., 0244123456"
                        value={holdCartPhone}
                        onChange={(e) => setHoldCartPhone(e.target.value)}
                        icon={Phone}
                    />

                    <div className="flex justify-end space-x-3 pt-4 border-t dark:border-slate-700">
                        <Button
                            variant="ghost"
                            onClick={() => {
                                setShowHoldCartModal(false);
                                setHoldCartLabel('');
                                setHoldCartPhone('');
                            }}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            onClick={handleHoldCart}
                            disabled={isHolding}
                        >
                            {isHolding ? 'Holding...' : 'Hold Cart'}
                        </Button>
                    </div>
                </div>
            </Modal>

            {/* Held Carts Drawer */}
            <HeldCartsDrawer
                isOpen={showHeldCartsDrawer}
                onClose={() => {
                    setShowHeldCartsDrawer(false);
                    loadHeldCartsCount();
                }}
                branchId={branchId}
                onRestoreCart={handleRestoreCart}
                currentCartHasItems={cartItems.length > 0}
            />

            {/* Cash Session Modal */}
            <SupervisorApproval
                request={approvalRequest}
                onClose={() => setApprovalRequest(null)}
                onApproved={(approval) => {
                    approvalIdsRef.current = { ...approvalIdsRef.current, [approvalRequest.action]: approval.approval_id };
                    setApprovalRequest(null);
                    processPayment();
                }}
            />

            <OpenCashSessionModal
                isOpen={showSessionModal}
                onClose={handleSessionModalClose}
                onSessionOpened={handleSessionOpened}
                allowClose={true}
            />

            {/* Batch Selection Modal */}
            <BatchSelectionModal
                isOpen={showBatchModal}
                onClose={() => {
                    setShowBatchModal(false);
                    setSelectedProductForBatch(null);
                }}
                product={selectedProductForBatch}
                onSelectBatch={handleBatchSelect}
            />

            {/* The prescription being dispensed, as written */}
            {scanPages && salePrescription && (
                <ImageViewer pages={scanPages} title={`Prescription ${salePrescription.prescription_number}`} onClose={() => setScanPages(null)} />
            )}
        </div>
    );
};