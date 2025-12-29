/**
 * Validation Utilities
 * Reusable validation functions for form inputs
 */

/**
 * Validation Rules
 */
export const ValidationRules = {
  // Required field
  required: (value) => {
    if (value === null || value === undefined) return 'This field is required';
    if (typeof value === 'string' && value.trim() === '') return 'This field is required';
    if (Array.isArray(value) && value.length === 0) return 'This field is required';
    return null;
  },

  // Email validation
  email: (value) => {
    if (!value) return null; // Allow empty (use required rule for that)
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(value) ? null : 'Please enter a valid email address';
  },

  // Phone number validation (Ghana format)
  phone: (value) => {
    if (!value) return null;
    // Ghana phone: 0XXXXXXXXX (10 digits) or +233XXXXXXXXX
    const phoneRegex = /^(\+233|0)[2-9]\d{8}$/;
    return phoneRegex.test(value.replace(/\s/g, ''))
      ? null
      : 'Please enter a valid phone number (e.g., 0244123456)';
  },

  // Minimum length
  minLength: (min) => (value) => {
    if (!value) return null;
    return value.length >= min ? null : `Must be at least ${min} characters`;
  },

  // Maximum length
  maxLength: (max) => (value) => {
    if (!value) return null;
    return value.length <= max ? null : `Must be no more than ${max} characters`;
  },

  // Minimum value
  minValue: (min) => (value) => {
    if (value === null || value === undefined || value === '') return null;
    const num = parseFloat(value);
    return num >= min ? null : `Must be at least ${min}`;
  },

  // Maximum value
  maxValue: (max) => (value) => {
    if (value === null || value === undefined || value === '') return null;
    const num = parseFloat(value);
    return num <= max ? null : `Must be no more than ${max}`;
  },

  // Positive number
  positive: (value) => {
    if (value === null || value === undefined || value === '') return null;
    const num = parseFloat(value);
    return num > 0 ? null : 'Must be a positive number';
  },

  // Non-negative number
  nonNegative: (value) => {
    if (value === null || value === undefined || value === '') return null;
    const num = parseFloat(value);
    return num >= 0 ? null : 'Cannot be negative';
  },

  // Integer validation
  integer: (value) => {
    if (value === null || value === undefined || value === '') return null;
    return Number.isInteger(Number(value)) ? null : 'Must be a whole number';
  },

  // Username validation (alphanumeric, underscore, dot)
  username: (value) => {
    if (!value) return null;
    const usernameRegex = /^[a-zA-Z0-9_.]{3,20}$/;
    return usernameRegex.test(value)
      ? null
      : 'Username must be 3-20 characters (letters, numbers, _ or .)';
  },

  // Password strength
  passwordStrength: (value) => {
    if (!value) return null;
    if (value.length < 6) return 'Password must be at least 6 characters';
    if (!/[A-Z]/.test(value)) return 'Password must contain an uppercase letter';
    if (!/[a-z]/.test(value)) return 'Password must contain a lowercase letter';
    if (!/[0-9]/.test(value)) return 'Password must contain a number';
    return null;
  },

  // Match another field
  matches: (fieldName, fieldLabel = 'field') => (value, formData) => {
    if (!value) return null;
    return value === formData[fieldName]
      ? null
      : `Must match ${fieldLabel}`;
  },

  // Barcode validation (alphanumeric, 6-20 chars)
  barcode: (value) => {
    if (!value) return null;
    const barcodeRegex = /^[A-Z0-9]{6,20}$/i;
    return barcodeRegex.test(value)
      ? null
      : 'Barcode must be 6-20 alphanumeric characters';
  },

  // Date validation
  date: (value) => {
    if (!value) return null;
    const date = new Date(value);
    return !isNaN(date.getTime()) ? null : 'Please enter a valid date';
  },

  // Future date
  futureDate: (value) => {
    if (!value) return null;
    const date = new Date(value);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return date >= today ? null : 'Date must be in the future';
  },

  // Past date
  pastDate: (value) => {
    if (!value) return null;
    const date = new Date(value);
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    return date <= today ? null : 'Date must be in the past';
  },

  // URL validation
  url: (value) => {
    if (!value) return null;
    try {
      new URL(value);
      return null;
    } catch {
      return 'Please enter a valid URL';
    }
  },

  // Decimal places
  decimalPlaces: (places) => (value) => {
    if (value === null || value === undefined || value === '') return null;
    const parts = value.toString().split('.');
    if (parts.length === 1) return null; // No decimal
    return parts[1].length <= places
      ? null
      : `Maximum ${places} decimal places allowed`;
  },

  // Custom regex pattern
  pattern: (regex, message = 'Invalid format') => (value) => {
    if (!value) return null;
    return regex.test(value) ? null : message;
  },

  // Custom validation function
  custom: (validatorFn, message = 'Invalid value') => (value, formData) => {
    try {
      return validatorFn(value, formData) ? null : message;
    } catch (error) {
      return message;
    }
  },
};

/**
 * Validate a single field against multiple rules
 */
export function validateField(value, rules = [], formData = {}) {
  for (const rule of rules) {
    const error = rule(value, formData);
    if (error) return error;
  }
  return null;
}

/**
 * Validate entire form
 */
export function validateForm(formData, validationSchema) {
  const errors = {};

  for (const [fieldName, rules] of Object.entries(validationSchema)) {
    const error = validateField(formData[fieldName], rules, formData);
    if (error) {
      errors[fieldName] = error;
    }
  }

  return errors;
}

/**
 * Check if form has any errors
 */
export function isFormValid(errors) {
  return Object.keys(errors).length === 0;
}

/**
 * Pre-built validation schemas for common forms
 */
export const CommonSchemas = {
  // User form
  user: {
    username: [ValidationRules.required, ValidationRules.username],
    email: [ValidationRules.required, ValidationRules.email],
    full_name: [ValidationRules.required, ValidationRules.minLength(2)],
    phone: [ValidationRules.phone],
    role: [ValidationRules.required],
  },

  // Product form
  product: {
    name: [ValidationRules.required, ValidationRules.minLength(2)],
    category_id: [ValidationRules.required],
    unit_of_measure: [ValidationRules.required],
    selling_price: [ValidationRules.required, ValidationRules.positive],
    cost_price: [ValidationRules.positive],
    barcode: [ValidationRules.barcode],
  },

  // Inventory form
  inventory: {
    product_id: [ValidationRules.required],
    quantity_in_stock: [ValidationRules.required, ValidationRules.nonNegative, ValidationRules.integer],
    cost_price: [ValidationRules.required, ValidationRules.positive],
    selling_price: [ValidationRules.required, ValidationRules.positive],
    batch_number: [ValidationRules.required],
    expiry_date: [ValidationRules.date, ValidationRules.futureDate],
  },

  // Customer form
  customer: {
    full_name: [ValidationRules.required, ValidationRules.minLength(2)],
    phone: [ValidationRules.required, ValidationRules.phone],
    email: [ValidationRules.email],
  },

  // Supplier form
  supplier: {
    name: [ValidationRules.required, ValidationRules.minLength(2)],
    contact_person: [ValidationRules.minLength(2)],
    phone: [ValidationRules.required, ValidationRules.phone],
    email: [ValidationRules.email],
  },

  // Password change
  passwordChange: {
    oldPassword: [ValidationRules.required],
    newPassword: [ValidationRules.required, ValidationRules.passwordStrength],
    confirmPassword: [
      ValidationRules.required,
      ValidationRules.matches('newPassword', 'new password'),
    ],
  },

  // Login form
  login: {
    username: [ValidationRules.required],
    password: [ValidationRules.required],
  },
};

/**
 * Sanitize input to prevent XSS and injection attacks
 */
export function sanitizeInput(input) {
  if (typeof input !== 'string') return input;

  return input
    .trim()
    .replace(/[<>]/g, '') // Remove < and > to prevent HTML injection
    .replace(/javascript:/gi, '') // Remove javascript: protocol
    .replace(/on\w+=/gi, ''); // Remove event handlers
}

/**
 * Sanitize all form data
 */
export function sanitizeFormData(formData) {
  const sanitized = {};

  for (const [key, value] of Object.entries(formData)) {
    if (typeof value === 'string') {
      sanitized[key] = sanitizeInput(value);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}
