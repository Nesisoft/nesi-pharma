import db, { generateId, now } from './database/db';

/**
 * Prescription Service
 * Handles prescription workflow and dispensing
 */

// Generate prescription number
const generatePrescriptionNumber = () => {
  const date = new Date();
  const year = date.getFullYear().toString().slice(-2);
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  const random = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
  return `RX-${year}${month}${day}-${random}`;
};

// Get all prescriptions for an organization
export const getPrescriptions = async (organizationId, branchId, options = {}) => {
  try {
    // Guard against invalid organizationId
    if (!organizationId) {
      console.warn('getPrescriptions: organizationId is required');
      return [];
    }

    const { searchTerm, status, customerId } = options;

    let prescriptions = await db.prescriptions
      .where('organization_id')
      .equals(organizationId)
      .filter(p => !branchId || p.branch_id === branchId)
      .reverse()
      .sortBy('created_at');

    // Filter by status
    if (status && status !== 'all') {
      prescriptions = prescriptions.filter(p => p.status === status);
    }

    // Filter by customer
    if (customerId) {
      prescriptions = prescriptions.filter(p => p.customer_id === customerId);
    }

    // Search filter
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      prescriptions = prescriptions.filter(p =>
        p.prescription_number?.toLowerCase().includes(search) ||
        p.prescriber_name?.toLowerCase().includes(search) ||
        p.patient_name?.toLowerCase().includes(search)
      );
    }

    // Enrich with customer and item data
    const enriched = await Promise.all(
      prescriptions.map(async (prescription) => {
        let customer = null;
        if (prescription.customer_id) {
          customer = await db.customers.get(prescription.customer_id);
        }

        const items = await db.prescription_items
          .where('prescription_id')
          .equals(prescription.id)
          .toArray();

        return {
          ...prescription,
          customer_name: customer?.full_name || prescription.patient_name || 'Walk-in',
          item_count: items.length,
        };
      })
    );

    return enriched;
  } catch (error) {
    console.error('Error getting prescriptions:', error);
    throw error;
  }
};

// Get a single prescription with items
export const getPrescription = async (prescriptionId) => {
  try {
    const prescription = await db.prescriptions.get(prescriptionId);
    if (!prescription) return null;

    // Get customer info
    let customer = null;
    if (prescription.customer_id) {
      customer = await db.customers.get(prescription.customer_id);
    }

    // Get prescription items with product details
    const items = await db.prescription_items
      .where('prescription_id')
      .equals(prescriptionId)
      .toArray();

    const enrichedItems = await Promise.all(
      items.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          generic_name: product?.generic_name || '',
        };
      })
    );

    return {
      ...prescription,
      customer,
      items: enrichedItems,
    };
  } catch (error) {
    console.error('Error getting prescription:', error);
    throw error;
  }
};

// Create a new prescription
export const createPrescription = async (organizationId, branchId, prescriptionData) => {
  try {
    const prescriptionId = generateId();
    const prescriptionNumber = generatePrescriptionNumber();

    const prescription = {
      id: prescriptionId,
      organization_id: organizationId,
      branch_id: branchId,
      prescription_number: prescriptionNumber,
      customer_id: prescriptionData.customer_id || null,
      patient_name: prescriptionData.patient_name || null,
      patient_phone: prescriptionData.patient_phone || null,
      prescriber_name: prescriptionData.prescriber_name,
      prescriber_license: prescriptionData.prescriber_license || null,
      prescriber_phone: prescriptionData.prescriber_phone || null,
      hospital_clinic: prescriptionData.hospital_clinic || null,
      prescription_date: prescriptionData.prescription_date || now(),
      diagnosis: prescriptionData.diagnosis || null,
      notes: prescriptionData.notes || null,
      status: 'pending',
      created_at: now(),
      updated_at: now(),
    };

    await db.prescriptions.add(prescription);

    // Add prescription items
    if (prescriptionData.items && prescriptionData.items.length > 0) {
      for (const item of prescriptionData.items) {
        await db.prescription_items.add({
          id: generateId(),
          prescription_id: prescriptionId,
          product_id: item.product_id,
          quantity_prescribed: item.quantity_prescribed,
          quantity_dispensed: 0,
          dosage: item.dosage || null,
          frequency: item.frequency || null,
          duration: item.duration || null,
          instructions: item.instructions || null,
          status: 'pending',
          created_at: now(),
          updated_at: now(),
        });
      }
    }

    return await getPrescription(prescriptionId);
  } catch (error) {
    console.error('Error creating prescription:', error);
    throw error;
  }
};

// Update prescription
export const updatePrescription = async (prescriptionId, prescriptionData) => {
  try {
    const updates = {
      ...prescriptionData,
      updated_at: now(),
    };
    delete updates.id;
    delete updates.organization_id;
    delete updates.branch_id;
    delete updates.prescription_number;
    delete updates.created_at;
    delete updates.items;

    await db.prescriptions.update(prescriptionId, updates);
    return await getPrescription(prescriptionId);
  } catch (error) {
    console.error('Error updating prescription:', error);
    throw error;
  }
};

// Add item to prescription
export const addPrescriptionItem = async (prescriptionId, itemData) => {
  try {
    const item = {
      id: generateId(),
      prescription_id: prescriptionId,
      product_id: itemData.product_id,
      quantity_prescribed: itemData.quantity_prescribed,
      quantity_dispensed: 0,
      dosage: itemData.dosage || null,
      frequency: itemData.frequency || null,
      duration: itemData.duration || null,
      instructions: itemData.instructions || null,
      status: 'pending',
      created_at: now(),
      updated_at: now(),
    };

    await db.prescription_items.add(item);

    // Update prescription status
    await updatePrescriptionStatus(prescriptionId);

    return item;
  } catch (error) {
    console.error('Error adding prescription item:', error);
    throw error;
  }
};

// Update prescription item
export const updatePrescriptionItem = async (itemId, itemData) => {
  try {
    const updates = {
      ...itemData,
      updated_at: now(),
    };
    delete updates.id;
    delete updates.prescription_id;
    delete updates.created_at;

    await db.prescription_items.update(itemId, updates);

    // Get the item to find prescription ID
    const item = await db.prescription_items.get(itemId);
    if (item) {
      await updatePrescriptionStatus(item.prescription_id);
    }

    return await db.prescription_items.get(itemId);
  } catch (error) {
    console.error('Error updating prescription item:', error);
    throw error;
  }
};

// Remove item from prescription
export const removePrescriptionItem = async (itemId) => {
  try {
    const item = await db.prescription_items.get(itemId);
    await db.prescription_items.delete(itemId);

    if (item) {
      await updatePrescriptionStatus(item.prescription_id);
    }

    return true;
  } catch (error) {
    console.error('Error removing prescription item:', error);
    throw error;
  }
};

// Generate dispense sale number
const generateDispenseSaleNumber = () => {
  const date = new Date();
  const year = date.getFullYear().toString().slice(-2);
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  const random = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
  return `RX-DISP-${year}${month}${day}-${random}`;
};

// Dispense prescription items and create linked sale
export const dispensePrescription = async (prescriptionId, branchId, itemsToDispense, userId = null) => {
  try {
    // Get prescription details for sale creation
    const prescription = await db.prescriptions.get(prescriptionId);
    if (!prescription) {
      throw new Error('Prescription not found');
    }

    const saleItems = [];
    let subtotal = 0;

    for (const dispenseItem of itemsToDispense) {
      const item = await db.prescription_items.get(dispenseItem.item_id);
      if (!item) continue;

      const newDispensed = (item.quantity_dispensed || 0) + dispenseItem.quantity;
      const newStatus = newDispensed >= item.quantity_prescribed ? 'dispensed' : 'partial';

      // Update prescription item
      await db.prescription_items.update(item.id, {
        quantity_dispensed: newDispensed,
        status: newStatus,
        updated_at: now(),
      });

      // Get product details for sale item
      const product = await db.products.get(item.product_id);

      // Get inventory for price and batch info
      const inventory = await db.inventory
        .where({ branch_id: branchId, product_id: item.product_id })
        .first();

      if (inventory) {
        // Update inventory stock
        await db.inventory.update(inventory.id, {
          quantity_in_stock: Math.max(0, inventory.quantity_in_stock - dispenseItem.quantity),
          updated_at: now(),
        });

        // Prepare sale item data
        const unitPrice = inventory.selling_price || product?.selling_price || 0;
        const costPrice = inventory.cost_price || product?.cost_price || 0;
        const itemSubtotal = dispenseItem.quantity * unitPrice;
        subtotal += itemSubtotal;

        saleItems.push({
          product_id: item.product_id,
          product_name: product?.name || 'Unknown Product',
          batch_number: inventory.batch_number || null,
          expiry_date: inventory.expiry_date || null,
          quantity: dispenseItem.quantity,
          cost_price: costPrice,
          unit_price: unitPrice,
          subtotal: itemSubtotal,
        });
      }
    }

    // Create sale record linked to prescription if items were dispensed
    let saleId = null;
    if (saleItems.length > 0) {
      saleId = generateId();
      const saleNumber = generateDispenseSaleNumber();

      // Create the sale linked to prescription
      await db.sales.add({
        id: saleId,
        branch_id: branchId,
        sale_number: saleNumber,
        sale_date: now(),
        subtotal: subtotal,
        discount_amount: 0,
        tax_amount: 0,
        total_amount: subtotal,
        payment_method: 'prescription',
        is_mixed_payment: false,
        amount_tendered: subtotal,
        change_amount: 0,
        status: 'completed',
        prescription_id: prescriptionId,
        customer_id: prescription.customer_id || null,
        notes: `Dispensed from prescription ${prescription.prescription_number}`,
        created_at: now(),
        updated_at: now(),
        created_by: userId,
      });

      // Create sale items
      for (const item of saleItems) {
        await db.sale_items.add({
          id: generateId(),
          sale_id: saleId,
          product_id: item.product_id,
          batch_number: item.batch_number,
          expiry_date: item.expiry_date,
          quantity: item.quantity,
          cost_price: item.cost_price,
          unit_price: item.unit_price,
          discount_amount: 0,
          subtotal: item.subtotal,
          created_at: now(),
        });
      }

      // Update prescription with sale reference
      await db.prescriptions.update(prescriptionId, {
        sale_id: saleId,
        updated_at: now(),
      });
    }

    // Update prescription status
    await updatePrescriptionStatus(prescriptionId);

    const result = await getPrescription(prescriptionId);
    return {
      ...result,
      sale_id: saleId,
    };
  } catch (error) {
    console.error('Error dispensing prescription:', error);
    throw error;
  }
};

// Update prescription status based on items
const updatePrescriptionStatus = async (prescriptionId) => {
  try {
    const items = await db.prescription_items
      .where('prescription_id')
      .equals(prescriptionId)
      .toArray();

    if (items.length === 0) {
      await db.prescriptions.update(prescriptionId, {
        status: 'pending',
        updated_at: now(),
      });
      return;
    }

    const allDispensed = items.every(item => item.status === 'dispensed');
    const anyDispensed = items.some(item => item.quantity_dispensed > 0);

    let status = 'pending';
    if (allDispensed) {
      status = 'dispensed';
    } else if (anyDispensed) {
      status = 'partial';
    }

    await db.prescriptions.update(prescriptionId, {
      status,
      updated_at: now(),
    });
  } catch (error) {
    console.error('Error updating prescription status:', error);
  }
};

// Cancel prescription
export const cancelPrescription = async (prescriptionId, reason) => {
  try {
    await db.prescriptions.update(prescriptionId, {
      status: 'cancelled',
      cancellation_reason: reason,
      updated_at: now(),
    });

    // Cancel all items
    const items = await db.prescription_items
      .where('prescription_id')
      .equals(prescriptionId)
      .toArray();

    for (const item of items) {
      await db.prescription_items.update(item.id, {
        status: 'cancelled',
        updated_at: now(),
      });
    }

    return await getPrescription(prescriptionId);
  } catch (error) {
    console.error('Error cancelling prescription:', error);
    throw error;
  }
};

// Get prescription statistics
export const getPrescriptionStats = async (organizationId, branchId) => {
  try {
    // Guard against invalid organizationId
    if (!organizationId) {
      console.warn('getPrescriptionStats: organizationId is required');
      return {
        total: 0,
        pending: 0,
        partial: 0,
        dispensed: 0,
        cancelled: 0,
        todayCount: 0,
      };
    }

    const prescriptions = await db.prescriptions
      .where('organization_id')
      .equals(organizationId)
      .filter(p => !branchId || p.branch_id === branchId)
      .toArray();

    const today = new Date().toISOString().split('T')[0];
    const todayPrescriptions = prescriptions.filter(p =>
      p.created_at.startsWith(today)
    );

    return {
      total: prescriptions.length,
      pending: prescriptions.filter(p => p.status === 'pending').length,
      partial: prescriptions.filter(p => p.status === 'partial').length,
      dispensed: prescriptions.filter(p => p.status === 'dispensed').length,
      cancelled: prescriptions.filter(p => p.status === 'cancelled').length,
      todayCount: todayPrescriptions.length,
    };
  } catch (error) {
    console.error('Error getting prescription stats:', error);
    throw error;
  }
};

// Get sales linked to a prescription
export const getPrescriptionSales = async (prescriptionId) => {
  try {
    const sales = await db.sales
      .where('prescription_id')
      .equals(prescriptionId)
      .toArray();

    // Enrich with sale items
    const enriched = await Promise.all(
      sales.map(async (sale) => {
        const items = await db.sale_items
          .where('sale_id')
          .equals(sale.id)
          .toArray();

        const enrichedItems = await Promise.all(
          items.map(async (item) => {
            const product = await db.products.get(item.product_id);
            return {
              ...item,
              product_name: product?.name || 'Unknown Product',
            };
          })
        );

        return {
          ...sale,
          items: enrichedItems,
        };
      })
    );

    return enriched;
  } catch (error) {
    console.error('Error getting prescription sales:', error);
    throw error;
  }
};

export default {
  getPrescriptions,
  getPrescription,
  createPrescription,
  updatePrescription,
  addPrescriptionItem,
  updatePrescriptionItem,
  removePrescriptionItem,
  dispensePrescription,
  cancelPrescription,
  getPrescriptionStats,
  getPrescriptionSales,
};
