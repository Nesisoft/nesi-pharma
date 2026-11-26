import { describe, it, expect } from 'vitest';
import {
  ValidationRules,
  validateField,
  validateForm,
  isFormValid,
  sanitizeInput,
  sanitizeFormData,
  CommonSchemas,
} from '../validation';

describe('ValidationRules', () => {
  describe('required', () => {
    it('returns error for null value', () => {
      expect(ValidationRules.required(null)).toBe('This field is required');
    });

    it('returns error for undefined value', () => {
      expect(ValidationRules.required(undefined)).toBe('This field is required');
    });

    it('returns error for empty string', () => {
      expect(ValidationRules.required('')).toBe('This field is required');
      expect(ValidationRules.required('   ')).toBe('This field is required');
    });

    it('returns error for empty array', () => {
      expect(ValidationRules.required([])).toBe('This field is required');
    });

    it('returns null for valid values', () => {
      expect(ValidationRules.required('text')).toBeNull();
      expect(ValidationRules.required(0)).toBeNull();
      expect(ValidationRules.required(['item'])).toBeNull();
    });
  });

  describe('email', () => {
    it('returns null for empty values (use required for that)', () => {
      expect(ValidationRules.email('')).toBeNull();
      expect(ValidationRules.email(null)).toBeNull();
    });

    it('returns error for invalid emails', () => {
      expect(ValidationRules.email('invalid')).toBe('Please enter a valid email address');
      expect(ValidationRules.email('invalid@')).toBe('Please enter a valid email address');
      expect(ValidationRules.email('@invalid.com')).toBe('Please enter a valid email address');
    });

    it('returns null for valid emails', () => {
      expect(ValidationRules.email('test@example.com')).toBeNull();
      expect(ValidationRules.email('user.name@domain.org')).toBeNull();
    });
  });

  describe('phone (Ghana format)', () => {
    it('returns null for empty values', () => {
      expect(ValidationRules.phone('')).toBeNull();
    });

    it('returns error for invalid phone numbers', () => {
      expect(ValidationRules.phone('12345')).toBe(
        'Please enter a valid phone number (e.g., 0244123456)'
      );
      expect(ValidationRules.phone('01234567890')).toBe(
        'Please enter a valid phone number (e.g., 0244123456)'
      );
    });

    it('returns null for valid Ghana phone numbers', () => {
      expect(ValidationRules.phone('0244123456')).toBeNull();
      expect(ValidationRules.phone('+233244123456')).toBeNull();
      expect(ValidationRules.phone('0 244 123 456')).toBeNull();
    });
  });

  describe('minLength', () => {
    it('returns null for empty values', () => {
      expect(ValidationRules.minLength(5)('')).toBeNull();
    });

    it('returns error for values shorter than min', () => {
      expect(ValidationRules.minLength(5)('abc')).toBe('Must be at least 5 characters');
    });

    it('returns null for values meeting minimum', () => {
      expect(ValidationRules.minLength(5)('abcde')).toBeNull();
      expect(ValidationRules.minLength(5)('abcdef')).toBeNull();
    });
  });

  describe('maxLength', () => {
    it('returns null for empty values', () => {
      expect(ValidationRules.maxLength(5)('')).toBeNull();
    });

    it('returns error for values longer than max', () => {
      expect(ValidationRules.maxLength(5)('abcdef')).toBe('Must be no more than 5 characters');
    });

    it('returns null for values within maximum', () => {
      expect(ValidationRules.maxLength(5)('abc')).toBeNull();
      expect(ValidationRules.maxLength(5)('abcde')).toBeNull();
    });
  });

  describe('minValue', () => {
    it('returns null for empty values', () => {
      expect(ValidationRules.minValue(10)(null)).toBeNull();
      expect(ValidationRules.minValue(10)(undefined)).toBeNull();
      expect(ValidationRules.minValue(10)('')).toBeNull();
    });

    it('returns error for values below minimum', () => {
      expect(ValidationRules.minValue(10)(5)).toBe('Must be at least 10');
    });

    it('returns null for values at or above minimum', () => {
      expect(ValidationRules.minValue(10)(10)).toBeNull();
      expect(ValidationRules.minValue(10)(15)).toBeNull();
    });
  });

  describe('maxValue', () => {
    it('returns error for values above maximum', () => {
      expect(ValidationRules.maxValue(10)(15)).toBe('Must be no more than 10');
    });

    it('returns null for values at or below maximum', () => {
      expect(ValidationRules.maxValue(10)(10)).toBeNull();
      expect(ValidationRules.maxValue(10)(5)).toBeNull();
    });
  });

  describe('positive', () => {
    it('returns error for zero and negative numbers', () => {
      expect(ValidationRules.positive(0)).toBe('Must be a positive number');
      expect(ValidationRules.positive(-5)).toBe('Must be a positive number');
    });

    it('returns null for positive numbers', () => {
      expect(ValidationRules.positive(1)).toBeNull();
      expect(ValidationRules.positive(100)).toBeNull();
    });
  });

  describe('nonNegative', () => {
    it('returns error for negative numbers', () => {
      expect(ValidationRules.nonNegative(-5)).toBe('Cannot be negative');
    });

    it('returns null for zero and positive numbers', () => {
      expect(ValidationRules.nonNegative(0)).toBeNull();
      expect(ValidationRules.nonNegative(5)).toBeNull();
    });
  });

  describe('integer', () => {
    it('returns error for non-integer numbers', () => {
      expect(ValidationRules.integer(5.5)).toBe('Must be a whole number');
    });

    it('returns null for integers', () => {
      expect(ValidationRules.integer(5)).toBeNull();
      expect(ValidationRules.integer(0)).toBeNull();
      expect(ValidationRules.integer(-3)).toBeNull();
    });
  });

  describe('username', () => {
    it('returns error for invalid usernames', () => {
      expect(ValidationRules.username('ab')).toBe(
        'Username must be 3-20 characters (letters, numbers, _ or .)'
      );
      expect(ValidationRules.username('user@name')).toBe(
        'Username must be 3-20 characters (letters, numbers, _ or .)'
      );
    });

    it('returns null for valid usernames', () => {
      expect(ValidationRules.username('john_doe')).toBeNull();
      expect(ValidationRules.username('user.name123')).toBeNull();
    });
  });

  // The server's rule (backend/src/constants/passwordRules.js)
  describe('passwordStrength', () => {
    it('returns the server\'s reason for a weak password', () => {
      expect(ValidationRules.passwordStrength('Abc12')).toBe('The password must be at least 8 characters');
      expect(ValidationRules.passwordStrength('password123')).toMatch(/first anyone would try/);
      expect(ValidationRules.passwordStrength('kofi.asante7', { username: 'kofi.asante' })).toBe(
        'The password cannot contain the username'
      );
    });

    it('returns null for a good password', () => {
      expect(ValidationRules.passwordStrength('long enough words')).toBeNull();
      expect(ValidationRules.passwordStrength('Counter-Till-7', { username: 'yaw' })).toBeNull();
    });
  });

  describe('matches', () => {
    it('returns error when fields do not match', () => {
      const formData = { password: 'abc123', confirmPassword: 'abc456' };
      const rule = ValidationRules.matches('password', 'password');
      expect(rule('abc456', formData)).toBe('Must match password');
    });

    it('returns null when fields match', () => {
      const formData = { password: 'abc123', confirmPassword: 'abc123' };
      const rule = ValidationRules.matches('password', 'password');
      expect(rule('abc123', formData)).toBeNull();
    });
  });

  describe('barcode', () => {
    it('returns error for invalid barcodes', () => {
      expect(ValidationRules.barcode('abc')).toBe(
        'Barcode must be 6-20 alphanumeric characters'
      );
      expect(ValidationRules.barcode('abc-123')).toBe(
        'Barcode must be 6-20 alphanumeric characters'
      );
    });

    it('returns null for valid barcodes', () => {
      expect(ValidationRules.barcode('ABC123')).toBeNull();
      expect(ValidationRules.barcode('1234567890')).toBeNull();
    });
  });

  describe('date', () => {
    it('returns error for invalid dates', () => {
      expect(ValidationRules.date('not-a-date')).toBe('Please enter a valid date');
    });

    it('returns null for valid dates', () => {
      expect(ValidationRules.date('2024-01-15')).toBeNull();
      expect(ValidationRules.date('2024-12-31')).toBeNull();
    });
  });

  describe('futureDate', () => {
    it('returns error for past dates', () => {
      expect(ValidationRules.futureDate('2020-01-01')).toBe('Date must be in the future');
    });

    it('returns null for future dates', () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);
      expect(ValidationRules.futureDate(futureDate.toISOString())).toBeNull();
    });
  });

  describe('pastDate', () => {
    it('returns error for future dates', () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);
      expect(ValidationRules.pastDate(futureDate.toISOString())).toBe(
        'Date must be in the past'
      );
    });

    it('returns null for past dates', () => {
      expect(ValidationRules.pastDate('2020-01-01')).toBeNull();
    });
  });

  describe('url', () => {
    it('returns error for invalid URLs', () => {
      expect(ValidationRules.url('not-a-url')).toBe('Please enter a valid URL');
    });

    it('returns null for valid URLs', () => {
      expect(ValidationRules.url('https://example.com')).toBeNull();
      expect(ValidationRules.url('http://localhost:3000')).toBeNull();
    });
  });

  describe('decimalPlaces', () => {
    it('returns error for too many decimal places', () => {
      expect(ValidationRules.decimalPlaces(2)('10.123')).toBe(
        'Maximum 2 decimal places allowed'
      );
    });

    it('returns null for valid decimal places', () => {
      expect(ValidationRules.decimalPlaces(2)('10.12')).toBeNull();
      expect(ValidationRules.decimalPlaces(2)('10')).toBeNull();
    });
  });

  describe('pattern', () => {
    it('returns custom error for pattern mismatch', () => {
      const rule = ValidationRules.pattern(/^\d+$/, 'Must be digits only');
      expect(rule('abc')).toBe('Must be digits only');
    });

    it('returns null for pattern match', () => {
      const rule = ValidationRules.pattern(/^\d+$/, 'Must be digits only');
      expect(rule('123')).toBeNull();
    });
  });

  describe('custom', () => {
    it('returns custom error when validation fails', () => {
      const rule = ValidationRules.custom((v) => v > 5, 'Must be greater than 5');
      expect(rule(3)).toBe('Must be greater than 5');
    });

    it('returns null when validation passes', () => {
      const rule = ValidationRules.custom((v) => v > 5, 'Must be greater than 5');
      expect(rule(10)).toBeNull();
    });
  });
});

describe('validateField', () => {
  it('returns first error encountered', () => {
    const rules = [ValidationRules.required, ValidationRules.minLength(5)];
    expect(validateField('', rules)).toBe('This field is required');
  });

  it('returns null when all rules pass', () => {
    const rules = [ValidationRules.required, ValidationRules.minLength(3)];
    expect(validateField('hello', rules)).toBeNull();
  });

  it('returns null for empty rules array', () => {
    expect(validateField('value', [])).toBeNull();
  });
});

describe('validateForm', () => {
  it('returns errors for invalid fields', () => {
    const formData = { username: '', email: 'invalid' };
    const schema = {
      username: [ValidationRules.required],
      email: [ValidationRules.email],
    };

    const errors = validateForm(formData, schema);
    expect(errors.username).toBe('This field is required');
    expect(errors.email).toBe('Please enter a valid email address');
  });

  it('returns empty object for valid form', () => {
    const formData = { username: 'john', email: 'john@example.com' };
    const schema = {
      username: [ValidationRules.required],
      email: [ValidationRules.email],
    };

    const errors = validateForm(formData, schema);
    expect(Object.keys(errors)).toHaveLength(0);
  });
});

describe('isFormValid', () => {
  it('returns true for empty errors object', () => {
    expect(isFormValid({})).toBe(true);
  });

  it('returns false for non-empty errors object', () => {
    expect(isFormValid({ field: 'error' })).toBe(false);
  });
});

describe('sanitizeInput', () => {
  it('returns non-string values unchanged', () => {
    expect(sanitizeInput(123)).toBe(123);
    expect(sanitizeInput(null)).toBe(null);
  });

  it('trims whitespace', () => {
    expect(sanitizeInput('  hello  ')).toBe('hello');
  });

  it('removes HTML tags', () => {
    expect(sanitizeInput('<script>alert("xss")</script>')).toBe('scriptalert("xss")/script');
  });

  it('removes javascript: protocol', () => {
    expect(sanitizeInput('javascript:alert(1)')).toBe('alert(1)');
  });

  it('removes event handlers', () => {
    expect(sanitizeInput('onclick=alert(1)')).toBe('alert(1)');
  });
});

describe('sanitizeFormData', () => {
  it('sanitizes all string fields', () => {
    const formData = {
      name: '  John <script>  ',
      age: 25,
      email: ' john@example.com ',
    };

    const sanitized = sanitizeFormData(formData);
    expect(sanitized.name).toBe('John script');
    expect(sanitized.age).toBe(25);
    expect(sanitized.email).toBe('john@example.com');
  });
});

describe('CommonSchemas', () => {
  it('has user schema', () => {
    expect(CommonSchemas.user).toBeDefined();
    expect(CommonSchemas.user.username).toBeDefined();
    expect(CommonSchemas.user.email).toBeDefined();
  });

  it('has product schema', () => {
    expect(CommonSchemas.product).toBeDefined();
    expect(CommonSchemas.product.name).toBeDefined();
    expect(CommonSchemas.product.selling_price).toBeDefined();
  });

  it('has customer schema', () => {
    expect(CommonSchemas.customer).toBeDefined();
    expect(CommonSchemas.customer.full_name).toBeDefined();
    expect(CommonSchemas.customer.phone).toBeDefined();
  });

  it('has login schema', () => {
    expect(CommonSchemas.login).toBeDefined();
    expect(CommonSchemas.login.username).toBeDefined();
    expect(CommonSchemas.login.password).toBeDefined();
  });
});
