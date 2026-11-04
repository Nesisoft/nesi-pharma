import db, { generateId, now } from './db';
import { createLogger } from '../../utils/logger';

const log = createLogger('seedData');

/**
 * Database Seed Script
 * Populates the database with sample data for testing and demonstration
 */

// Helper to generate dates
const daysAgo = (days) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
};

const daysFromNow = (days) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().split('T')[0];
};

const monthsFromNow = (months) => {
  const date = new Date();
  date.setMonth(date.getMonth() + months);
  return date.toISOString().split('T')[0];
};

// Generate a simple hash for passwords (for demo only - use proper hashing in production)
const hashPassword = (password) => {
  return btoa(password + '_hashed');
};

export const seedDatabase = async () => {
  try {
    log.info('Starting database seed...');

    // Check if data already exists
    const existingOrgs = await db.organizations.count();
    if (existingOrgs > 0) {
      log.info('Database already has data. Skipping seed.');
      return { success: false, message: 'Database already seeded' };
    }

    // ============================================
    // 1. ORGANIZATION
    // ============================================
    const organizationId = generateId();
    await db.organizations.add({
      id: organizationId,
      name: 'PharmaCare Ghana Ltd',
      email: 'info@pharmacare.gh',
      phone: '+233 30 123 4567',
      address: '123 Independence Avenue, Accra',
      subscription_tier: 'professional',
      license_key: 'DEMO-PRO-2024',
      is_active: 1,
      created_at: daysAgo(365),
      updated_at: now(),
    });

    // ============================================
    // 2. BRANCHES
    // ============================================
    const mainBranchId = generateId();
    const secondBranchId = generateId();

    await db.branches.bulkAdd([
      {
        id: mainBranchId,
        organization_id: organizationId,
        name: 'Main Branch - Accra Central',
        address: '123 Independence Avenue, Accra',
        phone: '+233 30 123 4567',
        email: 'main@pharmacare.gh',
        is_active: 1,
        is_main: 1,
        created_at: daysAgo(365),
      },
      {
        id: secondBranchId,
        organization_id: organizationId,
        name: 'Tema Branch',
        address: '45 Harbor Road, Tema',
        phone: '+233 30 987 6543',
        email: 'tema@pharmacare.gh',
        is_active: 1,
        is_main: 0,
        created_at: daysAgo(180),
      },
    ]);

    // ============================================
    // 3. USERS
    // ============================================
    const adminUserId = generateId();
    const pharmacistUserId = generateId();
    const cashierUserId = generateId();

    await db.users.bulkAdd([
      {
        id: adminUserId,
        organization_id: organizationId,
        branch_id: mainBranchId,
        username: 'admin',
        email: 'admin@pharmacare.gh',
        password: hashPassword('admin123'),
        full_name: 'Kwame Asante',
        phone: '+233 24 111 2222',
        role: 'admin',
        is_active: 1,
        created_at: daysAgo(365),
        last_login: daysAgo(0),
      },
      {
        id: pharmacistUserId,
        organization_id: organizationId,
        branch_id: mainBranchId,
        username: 'pharmacist',
        email: 'pharmacist@pharmacare.gh',
        password: hashPassword('pharm123'),
        full_name: 'Ama Mensah',
        phone: '+233 24 333 4444',
        role: 'pharmacist',
        is_active: 1,
        created_at: daysAgo(300),
        last_login: daysAgo(1),
      },
      {
        id: cashierUserId,
        organization_id: organizationId,
        branch_id: mainBranchId,
        username: 'cashier',
        email: 'cashier@pharmacare.gh',
        password: hashPassword('cash123'),
        full_name: 'Kofi Owusu',
        phone: '+233 24 555 6666',
        role: 'cashier',
        is_active: 1,
        created_at: daysAgo(200),
        last_login: daysAgo(0),
      },
    ]);

    // ============================================
    // 4. PRODUCT CATEGORIES
    // ============================================
    const categories = [
      { id: generateId(), name: 'Antibiotics', description: 'Antimicrobial medications' },
      { id: generateId(), name: 'Pain Relief', description: 'Analgesics and anti-inflammatory drugs' },
      { id: generateId(), name: 'Cardiovascular', description: 'Heart and blood pressure medications' },
      { id: generateId(), name: 'Diabetes', description: 'Diabetes management medications' },
      { id: generateId(), name: 'Vitamins & Supplements', description: 'Nutritional supplements' },
      { id: generateId(), name: 'Respiratory', description: 'Cough, cold, and respiratory medications' },
      { id: generateId(), name: 'Gastrointestinal', description: 'Digestive system medications' },
      { id: generateId(), name: 'Skin Care', description: 'Dermatological products' },
      { id: generateId(), name: 'First Aid', description: 'First aid supplies and wound care' },
      { id: generateId(), name: 'Baby Care', description: 'Infant and child care products' },
    ];

    await db.product_categories.bulkAdd(
      categories.map(cat => ({
        ...cat,
        organization_id: organizationId,
        is_active: 1,
        created_at: daysAgo(365),
      }))
    );

    // ============================================
    // 5. PRODUCTS
    // ============================================
    const products = [
      // Antibiotics
      { name: 'Amoxicillin 500mg', generic_name: 'Amoxicillin', category: 0, barcode: '5901234123457', requires_prescription: 1, unit: 'capsule', reorder_level: 100 },
      { name: 'Azithromycin 250mg', generic_name: 'Azithromycin', category: 0, barcode: '5901234123458', requires_prescription: 1, unit: 'tablet', reorder_level: 50 },
      { name: 'Ciprofloxacin 500mg', generic_name: 'Ciprofloxacin', category: 0, barcode: '5901234123459', requires_prescription: 1, unit: 'tablet', reorder_level: 80 },
      { name: 'Metronidazole 400mg', generic_name: 'Metronidazole', category: 0, barcode: '5901234123460', requires_prescription: 1, unit: 'tablet', reorder_level: 100 },
      { name: 'Doxycycline 100mg', generic_name: 'Doxycycline', category: 0, barcode: '5901234123461', requires_prescription: 1, unit: 'capsule', reorder_level: 60 },

      // Pain Relief
      { name: 'Paracetamol 500mg', generic_name: 'Paracetamol', category: 1, barcode: '5901234123462', requires_prescription: 0, unit: 'tablet', reorder_level: 200 },
      { name: 'Ibuprofen 400mg', generic_name: 'Ibuprofen', category: 1, barcode: '5901234123463', requires_prescription: 0, unit: 'tablet', reorder_level: 150 },
      { name: 'Diclofenac 50mg', generic_name: 'Diclofenac', category: 1, barcode: '5901234123464', requires_prescription: 0, unit: 'tablet', reorder_level: 100 },
      { name: 'Tramadol 50mg', generic_name: 'Tramadol', category: 1, barcode: '5901234123465', requires_prescription: 1, unit: 'capsule', reorder_level: 50 },
      { name: 'Aspirin 75mg', generic_name: 'Acetylsalicylic Acid', category: 1, barcode: '5901234123466', requires_prescription: 0, unit: 'tablet', reorder_level: 100 },

      // Cardiovascular
      { name: 'Amlodipine 5mg', generic_name: 'Amlodipine', category: 2, barcode: '5901234123467', requires_prescription: 1, unit: 'tablet', reorder_level: 80 },
      { name: 'Lisinopril 10mg', generic_name: 'Lisinopril', category: 2, barcode: '5901234123468', requires_prescription: 1, unit: 'tablet', reorder_level: 60 },
      { name: 'Atorvastatin 20mg', generic_name: 'Atorvastatin', category: 2, barcode: '5901234123469', requires_prescription: 1, unit: 'tablet', reorder_level: 70 },
      { name: 'Losartan 50mg', generic_name: 'Losartan', category: 2, barcode: '5901234123470', requires_prescription: 1, unit: 'tablet', reorder_level: 60 },
      { name: 'Furosemide 40mg', generic_name: 'Furosemide', category: 2, barcode: '5901234123471', requires_prescription: 1, unit: 'tablet', reorder_level: 50 },

      // Diabetes
      { name: 'Metformin 500mg', generic_name: 'Metformin', category: 3, barcode: '5901234123472', requires_prescription: 1, unit: 'tablet', reorder_level: 100 },
      { name: 'Glibenclamide 5mg', generic_name: 'Glibenclamide', category: 3, barcode: '5901234123473', requires_prescription: 1, unit: 'tablet', reorder_level: 50 },
      { name: 'Insulin Glargine 100IU/ml', generic_name: 'Insulin Glargine', category: 3, barcode: '5901234123474', requires_prescription: 1, unit: 'vial', reorder_level: 20 },
      { name: 'Sitagliptin 100mg', generic_name: 'Sitagliptin', category: 3, barcode: '5901234123475', requires_prescription: 1, unit: 'tablet', reorder_level: 40 },

      // Vitamins & Supplements
      { name: 'Vitamin C 1000mg', generic_name: 'Ascorbic Acid', category: 4, barcode: '5901234123476', requires_prescription: 0, unit: 'tablet', reorder_level: 100 },
      { name: 'Vitamin D3 1000IU', generic_name: 'Cholecalciferol', category: 4, barcode: '5901234123477', requires_prescription: 0, unit: 'capsule', reorder_level: 80 },
      { name: 'Multivitamin Complex', generic_name: 'Multivitamins', category: 4, barcode: '5901234123478', requires_prescription: 0, unit: 'tablet', reorder_level: 100 },
      { name: 'Iron + Folic Acid', generic_name: 'Ferrous Sulfate + Folic Acid', category: 4, barcode: '5901234123479', requires_prescription: 0, unit: 'tablet', reorder_level: 80 },
      { name: 'Calcium + Vitamin D', generic_name: 'Calcium Carbonate + Vitamin D', category: 4, barcode: '5901234123480', requires_prescription: 0, unit: 'tablet', reorder_level: 60 },

      // Respiratory
      { name: 'Salbutamol Inhaler 100mcg', generic_name: 'Salbutamol', category: 5, barcode: '5901234123481', requires_prescription: 1, unit: 'inhaler', reorder_level: 30 },
      { name: 'Cetirizine 10mg', generic_name: 'Cetirizine', category: 5, barcode: '5901234123482', requires_prescription: 0, unit: 'tablet', reorder_level: 100 },
      { name: 'Loratadine 10mg', generic_name: 'Loratadine', category: 5, barcode: '5901234123483', requires_prescription: 0, unit: 'tablet', reorder_level: 80 },
      { name: 'Bromhexine 8mg', generic_name: 'Bromhexine', category: 5, barcode: '5901234123484', requires_prescription: 0, unit: 'tablet', reorder_level: 60 },
      { name: 'Cough Syrup 100ml', generic_name: 'Dextromethorphan', category: 5, barcode: '5901234123485', requires_prescription: 0, unit: 'bottle', reorder_level: 40 },

      // Gastrointestinal
      { name: 'Omeprazole 20mg', generic_name: 'Omeprazole', category: 6, barcode: '5901234123486', requires_prescription: 0, unit: 'capsule', reorder_level: 100 },
      { name: 'Loperamide 2mg', generic_name: 'Loperamide', category: 6, barcode: '5901234123487', requires_prescription: 0, unit: 'capsule', reorder_level: 80 },
      { name: 'ORS Sachets', generic_name: 'Oral Rehydration Salts', category: 6, barcode: '5901234123488', requires_prescription: 0, unit: 'sachet', reorder_level: 200 },
      { name: 'Antacid Suspension 200ml', generic_name: 'Magnesium Hydroxide', category: 6, barcode: '5901234123489', requires_prescription: 0, unit: 'bottle', reorder_level: 50 },

      // Skin Care
      { name: 'Hydrocortisone Cream 1%', generic_name: 'Hydrocortisone', category: 7, barcode: '5901234123490', requires_prescription: 0, unit: 'tube', reorder_level: 40 },
      { name: 'Clotrimazole Cream 1%', generic_name: 'Clotrimazole', category: 7, barcode: '5901234123491', requires_prescription: 0, unit: 'tube', reorder_level: 50 },
      { name: 'Calamine Lotion 100ml', generic_name: 'Calamine', category: 7, barcode: '5901234123492', requires_prescription: 0, unit: 'bottle', reorder_level: 40 },

      // First Aid
      { name: 'Bandage Roll 5cm', generic_name: 'Cotton Bandage', category: 8, barcode: '5901234123493', requires_prescription: 0, unit: 'roll', reorder_level: 100 },
      { name: 'Adhesive Plasters (Pack of 100)', generic_name: 'Adhesive Bandages', category: 8, barcode: '5901234123494', requires_prescription: 0, unit: 'pack', reorder_level: 50 },
      { name: 'Antiseptic Solution 100ml', generic_name: 'Povidone Iodine', category: 8, barcode: '5901234123495', requires_prescription: 0, unit: 'bottle', reorder_level: 60 },
      { name: 'Cotton Wool 50g', generic_name: 'Absorbent Cotton', category: 8, barcode: '5901234123496', requires_prescription: 0, unit: 'pack', reorder_level: 80 },

      // Baby Care
      { name: 'Baby Paracetamol Syrup 60ml', generic_name: 'Paracetamol', category: 9, barcode: '5901234123497', requires_prescription: 0, unit: 'bottle', reorder_level: 50 },
      { name: 'Gripe Water 150ml', generic_name: 'Gripe Water', category: 9, barcode: '5901234123498', requires_prescription: 0, unit: 'bottle', reorder_level: 40 },
      { name: 'Baby Zinc Drops 15ml', generic_name: 'Zinc Sulfate', category: 9, barcode: '5901234123499', requires_prescription: 0, unit: 'bottle', reorder_level: 30 },
    ];

    const productIds = [];
    for (const product of products) {
      const productId = generateId();
      productIds.push(productId);

      await db.products.add({
        id: productId,
        organization_id: organizationId,
        category_id: categories[product.category].id,
        name: product.name,
        generic_name: product.generic_name,
        barcode: product.barcode,
        description: `${product.generic_name} - ${product.unit}`,
        unit: product.unit,
        requires_prescription: product.requires_prescription,
        reorder_level: product.reorder_level,
        is_active: 1,
        created_at: daysAgo(365),
        updated_at: now(),
      });
    }

    // ============================================
    // 6. SUPPLIERS
    // ============================================
    const suppliers = [
      {
        id: generateId(),
        name: 'Ernest Chemists Ltd',
        contact_person: 'Ernest Boateng',
        email: 'orders@ernestchemists.com',
        phone: '+233 30 222 3333',
        address: 'Industrial Area, Accra',
        payment_terms: 'Net 30',
      },
      {
        id: generateId(),
        name: 'Tobinco Pharmaceuticals',
        contact_person: 'Samuel Amo Tobbin',
        email: 'sales@tobinco.com',
        phone: '+233 30 444 5555',
        address: 'Spintex Road, Accra',
        payment_terms: 'Net 45',
      },
      {
        id: generateId(),
        name: 'Kinapharma Ltd',
        contact_person: 'Isaac Kojo Amoako',
        email: 'procurement@kinapharma.com',
        phone: '+233 30 666 7777',
        address: 'Tema Industrial Area',
        payment_terms: 'Net 30',
      },
      {
        id: generateId(),
        name: 'Danadams Pharmaceutical',
        contact_person: 'Daniel Adams',
        email: 'orders@danadams.com',
        phone: '+233 30 888 9999',
        address: 'North Industrial Area, Accra',
        payment_terms: 'Net 60',
      },
      {
        id: generateId(),
        name: 'Entrance Pharmaceuticals',
        contact_person: 'Emmanuel Nartey',
        email: 'sales@entrancepharma.com',
        phone: '+233 30 111 0000',
        address: 'Achimota, Accra',
        payment_terms: 'Net 30',
      },
    ];

    await db.suppliers.bulkAdd(
      suppliers.map(sup => ({
        ...sup,
        organization_id: organizationId,
        is_active: 1,
        created_at: daysAgo(300),
        updated_at: now(),
      }))
    );

    // ============================================
    // 7. CUSTOMERS
    // ============================================
    const customers = [
      { full_name: 'Akosua Frimpong', phone: '+233 24 100 1001', email: 'akosua.f@email.com', address: 'Osu, Accra' },
      { full_name: 'Kwabena Mensah', phone: '+233 24 100 1002', email: 'kwabena.m@email.com', address: 'Madina, Accra' },
      { full_name: 'Abena Serwaa', phone: '+233 24 100 1003', email: 'abena.s@email.com', address: 'Tema Community 1' },
      { full_name: 'Kofi Agyemang', phone: '+233 24 100 1004', email: 'kofi.a@email.com', address: 'Dansoman, Accra' },
      { full_name: 'Esi Nyarko', phone: '+233 24 100 1005', email: 'esi.n@email.com', address: 'Labadi, Accra' },
      { full_name: 'Yaw Boateng', phone: '+233 24 100 1006', email: 'yaw.b@email.com', address: 'Cantonments, Accra' },
      { full_name: 'Adwoa Asante', phone: '+233 24 100 1007', email: 'adwoa.a@email.com', address: 'East Legon, Accra' },
      { full_name: 'Kweku Appiah', phone: '+233 24 100 1008', email: 'kweku.a@email.com', address: 'Spintex, Accra' },
      { full_name: 'Afua Darko', phone: '+233 24 100 1009', email: 'afua.d@email.com', address: 'Adabraka, Accra' },
      { full_name: 'Kojo Ansah', phone: '+233 24 100 1010', email: 'kojo.a@email.com', address: 'Airport Residential' },
      { full_name: 'Efua Owusu', phone: '+233 24 100 1011', email: 'efua.o@email.com', address: 'Dzorwulu, Accra' },
      { full_name: 'Kwame Adjei', phone: '+233 24 100 1012', email: 'kwame.adj@email.com', address: 'Tema Community 5' },
      { full_name: 'Ama Kusi', phone: '+233 24 100 1013', email: 'ama.k@email.com', address: 'Kasoa' },
      { full_name: 'Yaa Asantewaa', phone: '+233 24 100 1014', email: 'yaa.a@email.com', address: 'Teshie, Accra' },
      { full_name: 'Nana Osei', phone: '+233 24 100 1015', email: 'nana.o@email.com', address: 'Nungua, Accra' },
    ];

    await db.customers.bulkAdd(
      customers.map(cust => ({
        id: generateId(),
        organization_id: organizationId,
        ...cust,
        loyalty_points: Math.floor(Math.random() * 500),
        total_purchases: Math.floor(Math.random() * 2000),
        is_active: 1,
        created_at: daysAgo(Math.floor(Math.random() * 300)),
        updated_at: now(),
      }))
    );

    // ============================================
    // 8. INVENTORY (with batches and expiry dates)
    // ============================================
    const inventoryItems = [];

    for (let i = 0; i < productIds.length; i++) {
      const productId = productIds[i];
      const product = products[i];

      // Create 1-3 batches per product
      const numBatches = Math.floor(Math.random() * 3) + 1;

      for (let b = 0; b < numBatches; b++) {
        const batchNumber = `BN${String(i + 1).padStart(3, '0')}${String(b + 1).padStart(2, '0')}`;
        const costPrice = (Math.random() * 20 + 2).toFixed(2);
        const sellingPrice = (parseFloat(costPrice) * (1.3 + Math.random() * 0.4)).toFixed(2);
        const quantity = Math.floor(Math.random() * 200) + 20;

        // Expiry: 6 months to 3 years from now (some products might be closer to expiry)
        const expiryMonths = Math.floor(Math.random() * 30) + 6;

        inventoryItems.push({
          id: generateId(),
          branch_id: mainBranchId,
          product_id: productId,
          batch_number: batchNumber,
          expiry_date: monthsFromNow(expiryMonths),
          quantity_in_stock: quantity,
          cost_price: parseFloat(costPrice),
          selling_price: parseFloat(sellingPrice),
          supplier_id: suppliers[Math.floor(Math.random() * suppliers.length)].id,
          date_received: daysAgo(Math.floor(Math.random() * 60) + 10).split('T')[0],
          is_active: 1,
          created_at: daysAgo(Math.floor(Math.random() * 60) + 10),
          updated_at: now(),
        });
      }
    }

    await db.inventory.bulkAdd(inventoryItems);

    // ============================================
    // 9. SYSTEM SETTINGS (Feature Configuration)
    // ============================================
    const featureConfig = {
      customers: true,
      prescriptions: true,
      suppliers: true,
      barcodeScanning: true,
      multiUser: true,
      advancedReporting: true,
      stockAdjustments: true,
      auditLog: true,
      notifications: true,
      cartHolding: true,
      cashReconciliation: true,
      expiryAlerts: true,
      lowStockAlerts: true,
      purchaseOrders: true,
      goodsReceiving: true,
      supplierInvoicing: true,
    };

    await db.system_settings.add({
      id: generateId(),
      organization_id: organizationId,
      setting_key: 'feature_config',
      setting_value: JSON.stringify(featureConfig),
      setting_type: 'json',
      created_at: now(),
      updated_at: now(),
    });

    // Add some additional settings
    await db.system_settings.bulkAdd([
      {
        id: generateId(),
        organization_id: organizationId,
        setting_key: 'currency',
        setting_value: 'GHS',
        setting_type: 'string',
        created_at: now(),
        updated_at: now(),
      },
      {
        id: generateId(),
        organization_id: organizationId,
        setting_key: 'tax_rate',
        setting_value: '0',
        setting_type: 'number',
        created_at: now(),
        updated_at: now(),
      },
      {
        id: generateId(),
        organization_id: organizationId,
        setting_key: 'low_stock_threshold_days',
        setting_value: '30',
        setting_type: 'number',
        created_at: now(),
        updated_at: now(),
      },
      {
        id: generateId(),
        organization_id: organizationId,
        setting_key: 'expiry_alert_days',
        setting_value: '90',
        setting_type: 'number',
        created_at: now(),
        updated_at: now(),
      },
    ]);

    // ============================================
    // 10. LICENSE
    // ============================================
    await db.licenses.add({
      id: generateId(),
      organization_id: organizationId,
      license_key: 'DEMO-PRO-2024-PHARMACARE',
      tier: 'professional',
      issued_at: daysAgo(365),
      expires_at: daysFromNow(365),
      is_active: 1,
      created_at: daysAgo(365),
    });

    log.info('Database seed completed successfully!');
    log.info('-----------------------------------');
    log.info('Login Credentials:');
    log.info('  Admin: admin / admin123');
    log.info('  Pharmacist: pharmacist / pharm123');
    log.info('  Cashier: cashier / cash123');
    log.info('-----------------------------------');

    return {
      success: true,
      message: 'Database seeded successfully',
      data: {
        organization: organizationId,
        mainBranch: mainBranchId,
        users: { admin: adminUserId, pharmacist: pharmacistUserId, cashier: cashierUserId },
        productsCount: products.length,
        inventoryCount: inventoryItems.length,
        suppliersCount: suppliers.length,
        customersCount: customers.length,
      },
    };
  } catch (error) {
    log.error('Error seeding database:', error);
    throw error;
  }
};

// Function to clear all data and reseed
export const resetAndSeedDatabase = async () => {
  try {
    log.info('Clearing all database tables...');

    // Clear all tables
    await Promise.all([
      db.organizations.clear(),
      db.branches.clear(),
      db.users.clear(),
      db.sessions.clear(),
      db.product_categories.clear(),
      db.products.clear(),
      db.product_barcodes.clear(),
      db.inventory.clear(),
      db.stock_movements.clear(),
      db.customers.clear(),
      db.prescriptions.clear(),
      db.prescription_items.clear(),
      db.sales.clear(),
      db.sale_items.clear(),
      db.sale_payments.clear(),
      db.suppliers.clear(),
      db.audit_logs.clear(),
      db.system_settings.clear(),
      db.licenses.clear(),
      db.sync_queue.clear(),
      db.held_carts.clear(),
      db.returns.clear(),
      db.return_items.clear(),
      db.user_permissions.clear(),
      db.cash_sessions.clear(),
      db.notifications.clear(),
      db.purchase_orders.clear(),
      db.purchase_order_items.clear(),
      db.goods_receipts.clear(),
      db.goods_receipt_items.clear(),
      db.supplier_invoices.clear(),
      db.supplier_invoice_items.clear(),
      db.supplier_accounts.clear(),
      db.supplier_payments.clear(),
    ]);

    log.info('All tables cleared. Starting seed...');

    return await seedDatabase();
  } catch (error) {
    log.error('Error resetting database:', error);
    throw error;
  }
};

export default {
  seedDatabase,
  resetAndSeedDatabase,
};
