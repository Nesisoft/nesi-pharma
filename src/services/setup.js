/**
 * Setup Service
 *
 * Handles first-run system initialization.
 * This service is used before authentication is available.
 */

import { api } from '../api/client';
import { setCloud } from '../api/cloud';
import { createLogger } from '../utils/logger';
import { passwordProblem } from '../../backend/src/constants/passwordRules.js';

const log = createLogger('setup');

// Setup status constants
export const SETUP_STATUS = {
  UNINITIALIZED: 'UNINITIALIZED',
  READY: 'READY'
};

/**
 * Get the current setup status of the system. The cloud server answers
 * READY with cloud: true (it has no first-run wizard), which tells the app it
 * is on the cloud (api/cloud.js).
 * @returns {Promise<{status: string, initialized: boolean, cloud?: boolean}>}
 */
export const getSetupStatus = async () => {
  try {
    const response = await api.get('/setup/status');
    const status = response.data || { status: SETUP_STATUS.UNINITIALIZED, initialized: false };
    setCloud(status.cloud === true);
    return status;
  } catch (error) {
    log.error('Error checking setup status:', error);
    // If we can't reach the server, assume uninitialized
    throw error;
  }
};

/**
 * Get setup requirements (field validations)
 * @returns {Promise<object>}
 */
export const getSetupRequirements = async () => {
  try {
    const response = await api.get('/setup/requirements');
    return response.data;
  } catch (error) {
    log.error('Error getting setup requirements:', error);
    throw error;
  }
};

/**
 * Initialize the system with organization, branch, and admin user
 * @param {object} setupData - Setup configuration
 * @param {object} setupData.organization - Organization details
 * @param {object} setupData.branch - Main branch details
 * @param {object} setupData.admin - Admin user credentials
 * @param {object} [setupData.settings] - Optional system settings
 * @returns {Promise<object>}
 */
export const initializeSystem = async (setupData) => {
  try {
    const response = await api.post('/setup/initialize', setupData);

    if (!response.success) {
      throw new Error(response.error?.message || 'Setup failed');
    }

    return response.data;
  } catch (error) {
    log.error('Error initializing system:', error);
    throw error;
  }
};

/**
 * A new branch's PC joining its pharmacy on the cloud instead
 * (backend/src/services/branchPcSetup.js, cloud phase 3 step 5).
 * { available: the cloud's address is set, pending: { pharmacy, branch,
 * joinedAt } of a join still waiting for its data, or null }
 */
export const getCloudJoin = async () => (await api.get('/setup/cloud')).data;

/** Which pharmacy and branch the codes join: { pharmacy, branch, expiresAt, joined } */
export const checkCloudJoin = async ({ pharmacyCode, code }) => (await api.post('/setup/cloud/check', { pharmacyCode, code })).data;

/**
 * Join, and copy the pharmacy's data to this PC: { pharmacy, branch, rows }.
 * Without codes, a join waiting for its data fetches it again.
 */
export const joinCloud = async (codes = {}) => (await api.post('/setup/cloud/join', codes)).data;

/** Forget a join waiting for its data: { available, pending: null } */
export const stopCloudJoin = async () => (await api.post('/setup/cloud/stop', {})).data;

/**
 * Validate setup data before submission
 * @param {object} setupData
 * @returns {{isValid: boolean, errors: object}}
 */
export const validateSetupData = (setupData) => {
  const errors = {};

  // Organization validation
  if (!setupData.organization?.name?.trim()) {
    errors.organizationName = 'Organization name is required';
  } else if (setupData.organization.name.length < 2) {
    errors.organizationName = 'Organization name must be at least 2 characters';
  }

  // Branch validation
  if (!setupData.branch?.name?.trim()) {
    errors.branchName = 'Branch name is required';
  } else if (setupData.branch.name.length < 2) {
    errors.branchName = 'Branch name must be at least 2 characters';
  }

  // Admin validation
  if (!setupData.admin?.username?.trim()) {
    errors.adminUsername = 'Admin username is required';
  } else if (setupData.admin.username.length < 3) {
    errors.adminUsername = 'Username must be at least 3 characters';
  } else if (!/^[a-zA-Z0-9_]+$/.test(setupData.admin.username)) {
    errors.adminUsername = 'Username can only contain letters, numbers, and underscores';
  }

  if (!setupData.admin?.password) {
    errors.adminPassword = 'Admin password is required';
  } else {
    // The server's password rule
    const problem = passwordProblem(setupData.admin.password, { username: setupData.admin.username });
    if (problem) errors.adminPassword = problem;
  }

  if (!setupData.admin?.full_name?.trim()) {
    errors.adminFullName = 'Admin full name is required';
  }

  if (setupData.admin?.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(setupData.admin.email)) {
    errors.adminEmail = 'Invalid email format';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors
  };
};

export default {
  SETUP_STATUS,
  getSetupStatus,
  getSetupRequirements,
  initializeSystem,
  validateSetupData
};
