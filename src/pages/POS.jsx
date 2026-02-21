import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, Input, Button, Modal, Select, Badge } from '@/components/common';
import { POSCart, Receipt, HeldCartsDrawer, OpenCashSessionModal, BatchSelectionModal } from '@/components/features';
import { Search, Scan, CreditCard, Banknote, ScanLine, Volume2, VolumeX, Printer, X, CheckCircle, User, Phone, Plus, Trash2, Split, Download } from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { useFeature } from '@/hooks/useFeature';
import { FEATURES } from '@/config/features';
import { generateReceiptData, printReceipt, downloadReceiptPDF } from '@/services/receipt';
import { holdCart, getHeldCartsCount, cleanupExpiredCarts } from '@/services/heldCarts';
import { getCurrentSession } from '@/services/cashReconciliation';
import { createSale } from '@/services/sales';
import toast from 'react-hot-toast';

// Simple unique ID generator for payment splits
const generateId = () => `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

export const POS = () => {
    const { userId, branchId, organizationId, user } = useAuth();
    const navigate = useNavigate();
    const { isEnabled: barcodeScanningEnabled, loading: featureLoading } = useFeature(FEATURES.MODULES.BARCODE_SCANNING);
    const { isEnabled: cartHoldingEnabled } = useFeature(FEATURES.MODULES.CART_HOLDING);
    const [searchTerm, setSearchTerm] = useState('');
    const [products, setProducts] = useState([]);
    const [filteredProducts, setFilteredProducts] = useState([]);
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

    // Cart-level discount
    const [cartDiscount, setCartDiscount] = useState(0);
    const [cartDiscountType, setCartDiscountType] = useState('amount'); // 'amount' or 'percentage'

    // Cash session requirement
    const [showSessionModal, setShowSessionModal] = useState(false);
    const [currentSession, setCurrentSession] = useState(null);
    const [requireCashSession, setRequireCashSession] = useState(false);
    const [sessionCheckComplete, setSessionCheckComplete] = useState(false);

    // Batch selection modal
    const [showBatchModal, setShowBatchModal] = useState(false);
    const [selectedProductForBatch, setSelectedProductForBatch] = useState(null);

    // Barcode scanner handler
    const handleBarcodeScanned = useCallback((barcode) => {
        // Play beep sound if enabled
        if (soundEnabled) {
            playBeepSound();
        }

        // Find product by barcode
        const product = products.find(p =>
            p.barcode === barcode ||
            p.barcode?.toLowerCase() === barcode.toLowerCase()
        );

        if (product) {
            addToCartByBarcode(product);
            toast.success(`Scanned: ${product.name}`, {
                icon: '📦',
                duration: 2000,
            });
        } else {
            // Try to find in product_barcodes table (alternative barcodes)
            findProductByAlternativeBarcode(barcode);
        }
    }, [products, soundEnabled]);

    // Initialize barcode scanner (only if feature is enabled)
    // USB barcode scanners type quickly (10-100ms per char) and end with Enter
    const {
        isScanning,
        scannerEnabled,
        lastScannedCode,
        toggleScanner,
        manualScan
    } = useBarcodeScanner({
        onScan: handleBarcodeScanned,
        minLength: 3,
        maxDelay: 100, // Allow up to 100ms between characters for slower scanners
        enabled: barcodeScanningEnabled,
        preventDefault: true, // Prevent Enter from submitting forms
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
        } catch (error) {
            console.log('Audio not supported');
        }
    };

    // Find product by alternative barcode
    const findProductByAlternativeBarcode = async (barcode) => {
        try {
            // First check if product with this barcode exists in our loaded products
            const product = products.find(p =>
                p.barcode === barcode ||
                p.barcode?.toLowerCase() === barcode.toLowerCase()
            );

            if (product) {
                addToCartByBarcode(product);
                toast.success(`Scanned: ${product.name}`, {
                    icon: '📦',
                    duration: 2000,
                });
                return;
            }

            // If not found in loaded products, try API search
            const response = await api.get('/products', { barcode, is_active: 1 });
            if (response.success && response.data?.length > 0) {
                const apiProduct = response.data[0];
                // Try to find in our loaded products by ID
                const matchedProduct = products.find(p => p.id === apiProduct.id);
                if (matchedProduct) {
                    addToCartByBarcode(matchedProduct);
                    toast.success(`Scanned: ${matchedProduct.name}`, {
                        icon: '📦',
                        duration: 2000,
                    });
                    return;
                }
            }

            toast.error(`Product not found for barcode: ${barcode}`, {
                icon: '❌',
                duration: 3000,
            });
        } catch (error) {
            toast.error(`Product not found for barcode: ${barcode}`);
        }
    };

    // Add to cart (used by barcode scanner) - auto-selects FEFO batch
    const addToCartByBarcode = (product) => {
        // For barcode scanning, auto-select FEFO batch (don't show modal)
        const batch = getFEFOBatch(product);
        if (batch) {
            addItemWithBatch(product, batch, 1);
        } else {
            // Fallback for products without batch info
            const existingIndex = cartItems.findIndex(item => item.id === product.id);
            if (existingIndex >= 0) {
                const newItems = [...cartItems];
                if (newItems[existingIndex].quantity < product.stock) {
                    newItems[existingIndex].quantity += 1;
                    setCartItems(newItems);
                } else {
                    toast.error('Insufficient stock');
                }
            } else {
                setCartItems(prev => [...prev, { ...product, quantity: 1 }]);
            }
        }
    };

    // Handle manual barcode entry
    const handleManualBarcodeSubmit = () => {
        if (manualBarcode.trim()) {
            manualScan(manualBarcode.trim());
            setManualBarcode('');
            setShowManualBarcodeModal(false);
        }
    };

    // Handle upgrade message for restricted features
    const handleUpgradePrompt = (featureName) => {
        toast.error(
            `${featureName} is available in Standard, Professional, and Enterprise plans. Please upgrade to access this feature.`,
            { duration: 5000 }
        );
    };

    useEffect(() => {
        if (branchId) {
            loadProducts();
            loadHeldCartsCount();
            // Cleanup expired carts on load
            cleanupExpiredCarts(branchId);
        }
    }, [branchId]);

    // Check cash session requirement
    useEffect(() => {
        const checkCashSession = async () => {
            if (!branchId || !organizationId || !user?.id) {
                setSessionCheckComplete(true);
                return;
            }

            try {
                // Check if cash session requirement is enabled via API
                let isRequired = false;
                try {
                    const response = await api.get('/system-settings/require_cash_session');
                    if (response.success && response.data) {
                        isRequired = response.data.setting_value === 'true' || response.data.setting_value === true;
                    }
                } catch (e) {
                    // Setting not found, default to not required
                    isRequired = false;
                }

                setRequireCashSession(isRequired);

                // If required, check for current session
                if (isRequired) {
                    const session = await getCurrentSession(branchId, user.id);
                    setCurrentSession(session);

                    if (!session) {
                        // No session found - show modal
                        setShowSessionModal(true);
                    }
                }

                setSessionCheckComplete(true);
            } catch (error) {
                console.error('Error checking cash session:', error);
                setSessionCheckComplete(true);
            }
        };

        checkCashSession();
    }, [branchId, organizationId, user?.id]);

    // Load held carts count
    const loadHeldCartsCount = async () => {
        if (!branchId) return;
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

    // Handle restoring a cart
    const handleRestoreCart = (items, merge = false) => {
        if (merge && cartItems.length > 0) {
            // Merge items with existing cart
            const mergedItems = [...cartItems];
            items.forEach(newItem => {
                const existingIndex = mergedItems.findIndex(item => item.id === newItem.id);
                if (existingIndex >= 0) {
                    mergedItems[existingIndex].quantity += newItem.quantity;
                } else {
                    mergedItems.push(newItem);
                }
            });
            setCartItems(mergedItems);
        } else {
            // Replace current cart
            setCartItems(items);
        }
        loadHeldCartsCount();
    };

    useEffect(() => {
        if (searchTerm.trim() === '') {
        setFilteredProducts(products.slice(0, 20));
        } else {
        const filtered = products.filter(p => 
            p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
            p.generic_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
            p.barcode?.includes(searchTerm)
        );
        setFilteredProducts(filtered.slice(0, 20));
        }
    }, [searchTerm, products]);

    const loadProducts = async () => {
        try {
            // Get all products with inventory from API
            const response = await api.get('/sales/pos-products');

            if (response.success) {
                const productsWithStock = response.data || [];
                setProducts(productsWithStock);
                setFilteredProducts(productsWithStock.slice(0, 20));
            } else {
                setProducts([]);
                setFilteredProducts([]);
            }
        } catch (error) {
            console.error('Error loading products:', error);
            toast.error('Failed to load products');
            setProducts([]);
            setFilteredProducts([]);
        }
    };

    // Helper to get FEFO batch (First Expiry First Out)
    const getFEFOBatch = (product) => {
        if (!product.batches || product.batches.length === 0) return null;
        // Batches are already sorted by expiry date from backend
        return product.batches[0];
    };

    // Add item with specific batch to cart
    const addItemWithBatch = (product, batch, quantity = 1) => {
        // Create a unique cart item key using product ID and batch
        const cartItemKey = `${product.id}-${batch.batch_number}`;
        const existingIndex = cartItems.findIndex(
            item => item.id === product.id && item.batch_number === batch.batch_number
        );

        if (existingIndex >= 0) {
            const newItems = [...cartItems];
            const newQty = newItems[existingIndex].quantity + quantity;
            if (newQty <= batch.stock) {
                newItems[existingIndex].quantity = newQty;
                setCartItems(newItems);
                toast.success(`Increased ${product.name} quantity`);
            } else {
                toast.error('Insufficient stock in this batch');
            }
        } else {
            const cartItem = {
                ...product,
                quantity,
                // Batch-specific info
                batch_number: batch.batch_number,
                expiry_date: batch.expiry_date,
                inventory_id: batch.inventory_id,
                price: batch.price,
                cost_price: batch.cost_price,
                stock: batch.stock, // Stock for this specific batch
            };
            setCartItems([...cartItems, cartItem]);
            toast.success(`Added ${product.name} to cart`);
        }
    };

    // Handle batch selection from modal
    const handleBatchSelect = (selectedBatches) => {
        if (!selectedProductForBatch || selectedBatches.length === 0) return;

        for (const batch of selectedBatches) {
            addItemWithBatch(selectedProductForBatch, batch, batch.quantity || 1);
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
        const batch = getFEFOBatch(product);
        if (batch) {
            addItemWithBatch(product, batch, 1);
        } else {
            // Fallback for products without batch info (shouldn't happen normally)
            const existingIndex = cartItems.findIndex(item => item.id === product.id);
            if (existingIndex >= 0) {
                const newItems = [...cartItems];
                if (newItems[existingIndex].quantity < product.stock) {
                    newItems[existingIndex].quantity += 1;
                    setCartItems(newItems);
                    toast.success(`Increased ${product.name} quantity`);
                } else {
                    toast.error('Insufficient stock');
                }
            } else {
                setCartItems([...cartItems, { ...product, quantity: 1 }]);
                toast.success(`Added ${product.name} to cart`);
            }
        }
    };

    const updateQuantity = (index, newQuantity) => {
        if (newQuantity < 1) {
        removeItem(index);
        return;
        }
        
        const newItems = [...cartItems];
        if (newQuantity <= newItems[index].stock) {
        newItems[index].quantity = newQuantity;
        setCartItems(newItems);
        } else {
        toast.error('Insufficient stock');
        }
    };

    const removeItem = (index) => {
        const newItems = cartItems.filter((_, i) => i !== index);
        setCartItems(newItems);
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
        setShowPaymentModal(true);
    };

    // Mixed payment helpers
    const addPaymentSplit = () => {
        const usedMethods = paymentSplits.map(s => s.method);
        const availableMethods = PAYMENT_METHODS.filter(m => !usedMethods.includes(m));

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

    const getTotalSplitAmount = () => {
        return paymentSplits.reduce((sum, s) => sum + (parseFloat(s.amount) || 0), 0);
    };

    const getCartSubtotal = () => {
        return cartItems.reduce((sum, item) => sum + (item.quantity * item.price), 0);
    };

    const getCartDiscountAmount = () => {
        const subtotal = getCartSubtotal();
        const discountValue = parseFloat(cartDiscount) || 0;

        if (cartDiscountType === 'percentage') {
            return (subtotal * discountValue) / 100;
        }
        return discountValue;
    };

    const getCartTotal = () => {
        const subtotal = getCartSubtotal();
        const discountAmount = getCartDiscountAmount();
        return Math.max(0, subtotal - discountAmount); // Ensure total doesn't go below 0
    };

    const getRemainingAmount = () => {
        const total = getCartTotal();
        return total - getTotalSplitAmount();
    };

    const isMixedPaymentValid = () => {
        if (paymentSplits.length < 2) return false;
        const total = getCartTotal();
        const splitTotal = getTotalSplitAmount();
        // Allow small rounding difference (0.01)
        return Math.abs(total - splitTotal) < 0.01 && paymentSplits.every(s => parseFloat(s.amount) > 0);
    };

    const processPayment = async () => {
        try {
            const subtotal = getCartSubtotal();
            const discountAmount = getCartDiscountAmount();
            const total = getCartTotal();

            // Validate based on payment type
            if (paymentMethod === 'Mixed') {
                if (!isMixedPaymentValid()) {
                    toast.error('Split payments must add up to the total amount');
                    return;
                }
            } else if (paymentMethod === 'Cash' && parseFloat(amountTendered) < total) {
                toast.error('Amount tendered is less than total');
                return;
            }

            // Create sale
            const saleNumber = `SALE-${Date.now()}`;

            // Determine payment method display for mixed payments
            const displayPaymentMethod = paymentMethod === 'Mixed'
                ? 'Mixed (' + paymentSplits.map(s => s.method).join(', ') + ')'
                : paymentMethod;

            // Calculate cash tendered and change for mixed payments with cash component
            let cashTendered = 0;
            let changeAmount = 0;
            if (paymentMethod === 'Mixed') {
                const cashSplit = paymentSplits.find(s => s.method === 'Cash');
                cashTendered = cashSplit ? parseFloat(cashSplit.amount) : 0;
            } else if (paymentMethod === 'Cash') {
                cashTendered = parseFloat(amountTendered);
                changeAmount = cashTendered - total;
            }

            // Create sale using service (includes audit logging)
            const { id: saleId } = await createSale({
                branchId,
                organizationId,
                userId,
                saleNumber,
                subtotal,
                discountAmount,
                totalAmount: total,
                paymentMethod: displayPaymentMethod,
                isMixedPayment: paymentMethod === 'Mixed',
                amountTendered: cashTendered || total,
                changeAmount,
                items: cartItems,
                paymentSplits,
            });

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
            loadProducts();
        } catch (error) {
            console.error('Error processing payment:', error);
            toast.error('Failed to process payment');
        }
    };

    // Handle print receipt
    const handlePrintReceipt = () => {
        setIsPrinting(true);
        try {
            const success = printReceipt('receipt-content');
            if (success) {
                toast.success('Receipt sent to printer');
            } else {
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

    const subtotal = getCartSubtotal();
    const discountAmount = getCartDiscountAmount();
    const total = getCartTotal();
    const change = paymentMethod === 'Cash' && amountTendered ? parseFloat(amountTendered) - total : 0;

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
                                // Check if search term matches a barcode exactly
                                const product = products.find(p =>
                                    p.barcode?.toLowerCase() === searchTerm.trim().toLowerCase()
                                );
                                if (product) {
                                    addToCart(product);
                                    setSearchTerm('');
                                }
                            }
                        }}
                        />
                    </div>
                    <Button
                        variant={scannerEnabled ? "primary" : "outline"}
                        icon={ScanLine}
                        onClick={() => {
                            if (!barcodeScanningEnabled) {
                                handleUpgradePrompt('Barcode Scanning');
                            } else {
                                toggleScanner();
                            }
                        }}
                        disabled={!barcodeScanningEnabled}
                        title={
                            !barcodeScanningEnabled
                                ? 'Barcode scanning requires Standard plan or higher'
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
                                handleUpgradePrompt('Barcode Scanning');
                            } else {
                                setShowManualBarcodeModal(true);
                            }
                        }}
                        disabled={!barcodeScanningEnabled}
                        title={
                            !barcodeScanningEnabled
                                ? 'Barcode scanning requires Standard plan or higher'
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
                            <div className="flex justify-between items-start mb-2">
                            <div className="flex-1">
                                <h4 className="font-semibold text-slate-900 dark:text-white">{product.name}</h4>
                                {product.generic_name && (
                                <p className="text-sm text-slate-500">{product.generic_name}</p>
                                )}
                            </div>
                            <Badge variant={product.stock > 10 ? 'success' : 'warning'}>
                                {product.stock} left
                            </Badge>
                            </div>
                            <div className="flex justify-between items-center mt-3">
                            <span className="text-lg font-bold text-blue-600">
                                GHS {product.price}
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
                <POSCart
                    items={cartItems}
                    onUpdateQuantity={updateQuantity}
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
                onClose={() => setShowPaymentModal(false)}
                title="Process Payment"
                size="md"
            >
                <div className="space-y-4">
                {/* Cart Discount Section */}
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

                {/* Total Summary */}
                <div className="bg-slate-50 dark:bg-slate-800 p-4 rounded-lg">
                    <div className="space-y-2">
                        <div className="flex justify-between items-center">
                            <span>Subtotal:</span>
                            <span>GHS {subtotal.toFixed(2)}</span>
                        </div>
                        {discountAmount > 0 && (
                            <div className="flex justify-between items-center text-green-600">
                                <span>Discount:</span>
                                <span>-GHS {discountAmount.toFixed(2)}</span>
                            </div>
                        )}
                        <div className="flex justify-between items-center text-lg font-bold border-t pt-2">
                            <span>Total Amount:</span>
                            <span className="text-blue-600">GHS {total.toFixed(2)}</span>
                        </div>
                    </div>
                </div>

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
                    { value: 'Mixed', label: 'Split Payment (Multiple Methods)' },
                    ]}
                />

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
                    {amountTendered && change >= 0 && (
                        <div className="bg-green-50 p-4 rounded-lg border border-green-200">
                        <div className="flex justify-between items-center">
                            <span className="font-medium text-green-900">Change:</span>
                            <span className="text-xl font-bold text-green-600">
                            GHS {change.toFixed(2)}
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
                            {paymentSplits.length < PAYMENT_METHODS.length && (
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

                        {paymentSplits.map((split, index) => (
                            <div key={split.id} className="flex items-center gap-2">
                                <div className="flex-1">
                                    <Select
                                        value={split.method}
                                        onChange={(e) => updatePaymentSplit(split.id, 'method', e.target.value)}
                                        options={PAYMENT_METHODS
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
                            Math.abs(getRemainingAmount()) < 0.01
                                ? 'bg-green-50 border-green-200'
                                : getRemainingAmount() > 0
                                    ? 'bg-yellow-50 border-yellow-200'
                                    : 'bg-red-50 border-red-200'
                        }`}>
                            <div className="flex justify-between text-sm mb-1">
                                <span>Total Entered:</span>
                                <span className="font-medium">GHS {getTotalSplitAmount().toFixed(2)}</span>
                            </div>
                            <div className="flex justify-between text-sm">
                                <span>{getRemainingAmount() > 0 ? 'Remaining:' : 'Overpaid:'}</span>
                                <span className={`font-bold ${
                                    Math.abs(getRemainingAmount()) < 0.01
                                        ? 'text-green-600'
                                        : getRemainingAmount() > 0
                                            ? 'text-yellow-600'
                                            : 'text-red-600'
                                }`}>
                                    GHS {Math.abs(getRemainingAmount()).toFixed(2)}
                                </span>
                            </div>
                            {Math.abs(getRemainingAmount()) < 0.01 && (
                                <div className="flex items-center gap-1 mt-2 text-green-700 text-sm">
                                    <CheckCircle className="w-4 h-4" />
                                    <span>Amounts balanced</span>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                <div className="flex justify-end space-x-3 pt-4">
                    <Button variant="ghost" onClick={() => setShowPaymentModal(false)}>
                    Cancel
                    </Button>
                    <Button
                    variant="primary"
                    icon={paymentMethod === 'Mixed' ? Split : CreditCard}
                    onClick={processPayment}
                    disabled={
                        (paymentMethod === 'Cash' && (!amountTendered || change < 0)) ||
                        (paymentMethod === 'Mixed' && !isMixedPaymentValid())
                    }
                    >
                    Complete Sale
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
                                GHS {cartItems.reduce((sum, item) => sum + (item.quantity * item.price), 0).toFixed(2)}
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
        </div>
    );
};