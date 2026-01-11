/**
 * Prescription Service - API-Only Mode
 *
 * All prescription operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

/**
 * Get all prescriptions for an organization
 */
export const getPrescriptions = async (organizationId, branchId, options = {}) => {
  try {
    const { searchTerm, status, customerId } = options;

    const response = await api.prescriptions.list({
      branch_id: branchId,
      search: searchTerm,
      status: status !== 'all' ? status : undefined,
      customer_id: customerId,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting prescriptions:', error);
    throw error;
  }
};

/**
 * Get a single prescription with items
 */
export const getPrescription = async (prescriptionId) => {
  try {
    const response = await api.prescriptions.get(prescriptionId);
    return response.data;
  } catch (error) {
    if (error.status === 404) {
      return null;
    }
    console.error('Error getting prescription:', error);
    throw error;
  }
};

/**
 * Create a new prescription
 */
export const createPrescription = async (organizationId, branchId, prescriptionData) => {
  try {
    const response = await api.prescriptions.create({
      customer_id: prescriptionData.customer_id || null,
      patient_name: prescriptionData.patient_name || null,
      patient_phone: prescriptionData.patient_phone || null,
      prescriber_name: prescriptionData.prescriber_name,
      prescriber_license: prescriptionData.prescriber_license || null,
      prescriber_phone: prescriptionData.prescriber_phone || null,
      hospital_clinic: prescriptionData.hospital_clinic || null,
      prescription_date: prescriptionData.prescription_date || new Date().toISOString(),
      diagnosis: prescriptionData.diagnosis || null,
      notes: prescriptionData.notes || null,
      items: prescriptionData.items || [],
    });

    return response.data;
  } catch (error) {
    console.error('Error creating prescription:', error);
    throw error;
  }
};

/**
 * Update prescription
 */
export const updatePrescription = async (prescriptionId, prescriptionData) => {
  try {
    const updates = { ...prescriptionData };
    delete updates.id;
    delete updates.organization_id;
    delete updates.branch_id;
    delete updates.prescription_number;
    delete updates.created_at;
    delete updates.items;

    const response = await api.prescriptions.update(prescriptionId, updates);
    return response.data;
  } catch (error) {
    console.error('Error updating prescription:', error);
    throw error;
  }
};

/**
 * Add item to prescription
 */
export const addPrescriptionItem = async (prescriptionId, itemData) => {
  try {
    const response = await api.post(`/prescriptions/${prescriptionId}/items`, {
      product_id: itemData.product_id,
      quantity_prescribed: itemData.quantity_prescribed,
      dosage: itemData.dosage || null,
      frequency: itemData.frequency || null,
      duration: itemData.duration || null,
      instructions: itemData.instructions || null,
    });

    return response.data;
  } catch (error) {
    console.error('Error adding prescription item:', error);
    throw error;
  }
};

/**
 * Update prescription item
 */
export const updatePrescriptionItem = async (itemId, itemData) => {
  try {
    const response = await api.put(`/prescription-items/${itemId}`, itemData);
    return response.data;
  } catch (error) {
    console.error('Error updating prescription item:', error);
    throw error;
  }
};

/**
 * Remove item from prescription
 */
export const removePrescriptionItem = async (itemId) => {
  try {
    await api.delete(`/prescription-items/${itemId}`);
    return true;
  } catch (error) {
    console.error('Error removing prescription item:', error);
    throw error;
  }
};

/**
 * Dispense prescription items and create linked sale
 */
export const dispensePrescription = async (prescriptionId, branchId, itemsToDispense, userId = null) => {
  try {
    const response = await api.post(`/prescriptions/${prescriptionId}/dispense`, {
      items: itemsToDispense.map(item => ({
        item_id: item.item_id,
        quantity: item.quantity,
      })),
    });

    return response.data;
  } catch (error) {
    console.error('Error dispensing prescription:', error);
    throw error;
  }
};

/**
 * Cancel prescription
 */
export const cancelPrescription = async (prescriptionId, reason) => {
  try {
    const response = await api.put(`/prescriptions/${prescriptionId}/cancel`, {
      reason,
    });
    return response.data;
  } catch (error) {
    console.error('Error cancelling prescription:', error);
    throw error;
  }
};

/**
 * Get prescription statistics
 */
export const getPrescriptionStats = async (organizationId, branchId) => {
  try {
    const response = await api.get('/prescriptions/stats', {
      branch_id: branchId,
    });

    return response.data || {
      total: 0,
      pending: 0,
      partial: 0,
      dispensed: 0,
      cancelled: 0,
      todayCount: 0,
    };
  } catch (error) {
    console.error('Error getting prescription stats:', error);
    throw error;
  }
};

/**
 * Get sales linked to a prescription
 */
export const getPrescriptionSales = async (prescriptionId) => {
  try {
    const response = await api.get(`/prescriptions/${prescriptionId}/sales`);
    return response.data || [];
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
