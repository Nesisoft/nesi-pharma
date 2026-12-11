/**
 * Prescriptions (backend/src/routes/prescriptions.js). The list is read with
 * useServerList('/prescriptions'); dispensing happens at the till, as a sale
 * with the prescription (services/sales.js createSale prescriptionId), so a
 * pharmacist checks it (1.5.0, owner's decision).
 */

import { api } from "../api/client";
import { withBranch } from "../utils/branchScope";
import { createLogger } from "../utils/logger";

const log = createLogger("prescriptions");

/** Statuses a prescription can still be dispensed in */
export const OPEN_PRESCRIPTION_STATUSES = ["pending", "partial"];

/** Can the till dispense this prescription (open and not past its valid-until date)? */
export const canDispense = (prescription) =>
	Boolean(prescription) && OPEN_PRESCRIPTION_STATUSES.includes(prescription.status) && !prescription.is_expired;

/**
 * Owner's decision (2026-12-11): a prescription is dispensed only at the
 * branch that recorded it (the server refuses the sale: 409
 * PRESCRIPTION_OTHER_BRANCH). Is it another branch's than the till's?
 */
export const recordedAtAnotherBranch = (prescription, branchId) =>
	Boolean(prescription?.branch_id && branchId) && prescription.branch_id !== branchId;

/** The till's message for it: the same words as the server's (otherBranchMessage in backend/src/services/prescriptionDispensing.js) */
export const otherBranchMessage = (prescription) =>
	`Prescription ${prescription.prescription_number} was recorded at ${prescription.branch_name || "another branch"}: dispense it there, or record the paper prescription at this branch.`;

/**
 * A prescription with its items (quantity, quantity_dispensed, quantity_left)
 * and the sales that dispensed it (dispensings); null when there is none
 */
export const getPrescription = async (prescriptionId) => {
	try {
		const response = await api.prescriptions.get(prescriptionId);
		return response.data;
	} catch (error) {
		if (error.status === 404) {
			return null;
		}
		log.error("Error getting prescription:", error);
		throw error;
	}
};

/** The fields the server keeps, from the New Prescription form */
export const prescriptionBody = (prescriptionData) => ({
	branch_id: prescriptionData.branch_id || undefined,
	customer_id: prescriptionData.customer_id || null,
	patient_name: prescriptionData.patient_name || null,
	patient_phone: prescriptionData.patient_phone || null,
	prescriber_name: prescriptionData.prescriber_name,
	prescriber_license: prescriptionData.prescriber_license || null,
	prescriber_phone: prescriptionData.prescriber_phone || null,
	hospital_clinic: prescriptionData.hospital_clinic || null,
	prescription_date: prescriptionData.prescription_date || null,
	valid_until: prescriptionData.valid_until || null,
	diagnosis: prescriptionData.diagnosis || null,
	notes: prescriptionData.notes || null,
	items: (prescriptionData.items || []).map((item) => ({
		product_id: item.product_id,
		quantity: Number(item.quantity ?? item.quantity_prescribed),
		dosage: item.dosage || null,
		frequency: item.frequency || null,
		duration: item.duration || null,
		notes: item.notes || item.instructions || null,
	})),
});

/** Create a prescription (status pending) */
export const createPrescription = async (prescriptionData) => {
	try {
		const response = await api.prescriptions.create(prescriptionBody(prescriptionData));
		return response.data;
	} catch (error) {
		log.error("Error creating prescription:", error);
		throw error;
	}
};

/**
 * Change a prescription's details (and its items while nothing has been
 * dispensed: 409 PRESCRIPTION_DISPENSED after)
 */
export const updatePrescription = async (prescriptionId, updates) => {
	try {
		const response = await api.prescriptions.update(prescriptionId, updates);
		return response.data;
	} catch (error) {
		log.error("Error updating prescription:", error);
		throw error;
	}
};

/** Cancel a pending or part-dispensed prescription (what was dispensed stays) */
export const cancelPrescription = async (prescriptionId, reason) => {
	try {
		const response = await api.post(`/prescriptions/${prescriptionId}/cancel`, { reason });
		return response.data;
	} catch (error) {
		log.error("Error cancelling prescription:", error);
		throw error;
	}
};

/**
 * The page's cards: { total, pending, partial, dispensed, cancelled, open,
 * expired, todayCount } for the user's branch
 */
export const getPrescriptionStats = async (branch = null) => {
	try {
		const response = await api.get("/prescriptions/stats", withBranch(branch));
		return response.data;
	} catch (error) {
		log.error("Error getting prescription stats:", error);
		throw error;
	}
};

export default {
	getPrescription,
	createPrescription,
	updatePrescription,
	cancelPrescription,
	getPrescriptionStats,
	prescriptionBody,
	canDispense,
	recordedAtAnotherBranch,
	otherBranchMessage,
};
