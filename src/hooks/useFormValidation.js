import { useState, useCallback, useEffect } from 'react';
import { validateField, validateForm, isFormValid, sanitizeFormData } from '@/utils/validation';

/**
 * Custom hook for form validation
 * Provides real-time validation, error tracking, and form submission handling
 *
 * @param {Object} initialValues - Initial form values
 * @param {Object} validationSchema - Validation rules for each field
 * @param {Function} onSubmit - Submit handler function
 * @returns {Object} Form state and handlers
 */
export function useFormValidation(initialValues = {}, validationSchema = {}, onSubmit) {
  const [values, setValues] = useState(initialValues);
  const [errors, setErrors] = useState({});
  const [touched, setTouched] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitCount, setSubmitCount] = useState(0);

  // Reset form to initial values
  const resetForm = useCallback(() => {
    setValues(initialValues);
    setErrors({});
    setTouched({});
    setIsSubmitting(false);
    setSubmitCount(0);
  }, [initialValues]);

  // Update a single field value
  const setFieldValue = useCallback((fieldName, value) => {
    setValues((prev) => ({
      ...prev,
      [fieldName]: value,
    }));
  }, []);

  // Mark a field as touched
  const setFieldTouched = useCallback((fieldName, isTouched = true) => {
    setTouched((prev) => ({
      ...prev,
      [fieldName]: isTouched,
    }));
  }, []);

  // Set error for a specific field
  const setFieldError = useCallback((fieldName, error) => {
    setErrors((prev) => ({
      ...prev,
      [fieldName]: error,
    }));
  }, []);

  // Validate a single field
  const validateSingleField = useCallback(
    (fieldName) => {
      const rules = validationSchema[fieldName];
      if (!rules) return null;

      const error = validateField(values[fieldName], rules, values);
      setFieldError(fieldName, error);
      return error;
    },
    [values, validationSchema, setFieldError]
  );

  // Validate all fields
  const validateAllFields = useCallback(() => {
    const newErrors = validateForm(values, validationSchema);
    setErrors(newErrors);
    return newErrors;
  }, [values, validationSchema]);

  // Handle field change
  const handleChange = useCallback(
    (e) => {
      const { name, value, type, checked } = e.target;
      const fieldValue = type === 'checkbox' ? checked : value;

      setFieldValue(name, fieldValue);

      // Validate on change if field has been touched or form has been submitted
      if (touched[name] || submitCount > 0) {
        setTimeout(() => {
          const rules = validationSchema[name];
          if (rules) {
            const error = validateField(fieldValue, rules, {
              ...values,
              [name]: fieldValue,
            });
            setFieldError(name, error);
          }
        }, 0);
      }
    },
    [setFieldValue, setFieldError, touched, submitCount, validationSchema, values]
  );

  // Handle field blur
  const handleBlur = useCallback(
    (e) => {
      const { name } = e.target;
      setFieldTouched(name, true);
      validateSingleField(name);
    },
    [setFieldTouched, validateSingleField]
  );

  // Handle form submission
  const handleSubmit = useCallback(
    async (e) => {
      if (e) {
        e.preventDefault();
      }

      setSubmitCount((prev) => prev + 1);

      // Mark all fields as touched
      const allTouched = Object.keys(validationSchema).reduce((acc, key) => {
        acc[key] = true;
        return acc;
      }, {});
      setTouched(allTouched);

      // Validate all fields
      const validationErrors = validateAllFields();

      // If there are errors, don't submit
      if (!isFormValid(validationErrors)) {
        return;
      }

      // Sanitize form data
      const sanitizedValues = sanitizeFormData(values);

      // Submit form
      setIsSubmitting(true);
      try {
        if (onSubmit) {
          await onSubmit(sanitizedValues);
        }
      } catch (error) {
        console.error('Form submission error:', error);
        throw error;
      } finally {
        setIsSubmitting(false);
      }
    },
    [values, validationSchema, validateAllFields, onSubmit]
  );

  // Get field props for easy spreading
  const getFieldProps = useCallback(
    (fieldName) => ({
      name: fieldName,
      value: values[fieldName] || '',
      onChange: handleChange,
      onBlur: handleBlur,
      error: touched[fieldName] ? errors[fieldName] : undefined,
    }),
    [values, handleChange, handleBlur, touched, errors]
  );

  // Get field meta information
  const getFieldMeta = useCallback(
    (fieldName) => ({
      value: values[fieldName],
      error: errors[fieldName],
      touched: touched[fieldName],
      initialValue: initialValues[fieldName],
      isValid: !errors[fieldName],
      isDirty: values[fieldName] !== initialValues[fieldName],
    }),
    [values, errors, touched, initialValues]
  );

  // Check if form is valid
  const formIsValid = isFormValid(errors);

  // Check if form is dirty (has changes)
  const isDirty = Object.keys(values).some(
    (key) => values[key] !== initialValues[key]
  );

  return {
    // Form values
    values,
    setValues,
    setFieldValue,

    // Errors
    errors,
    setErrors,
    setFieldError,

    // Touched state
    touched,
    setTouched,
    setFieldTouched,

    // Validation
    validateField: validateSingleField,
    validateForm: validateAllFields,

    // Form state
    isValid: formIsValid,
    isDirty,
    isSubmitting,
    submitCount,

    // Handlers
    handleChange,
    handleBlur,
    handleSubmit,
    resetForm,

    // Helpers
    getFieldProps,
    getFieldMeta,
  };
}

/**
 * Example Usage:
 *
 * const {
 *   values,
 *   errors,
 *   touched,
 *   handleChange,
 *   handleBlur,
 *   handleSubmit,
 *   getFieldProps,
 *   isValid,
 *   isSubmitting,
 * } = useFormValidation(
 *   { username: '', email: '' }, // Initial values
 *   CommonSchemas.user, // Validation schema
 *   async (values) => {
 *     // Submit handler
 *     await createUser(values);
 *   }
 * );
 *
 * // In JSX:
 * <form onSubmit={handleSubmit}>
 *   <Input {...getFieldProps('username')} label="Username" />
 *   <Input {...getFieldProps('email')} label="Email" type="email" />
 *   <Button type="submit" disabled={!isValid || isSubmitting}>
 *     Submit
 *   </Button>
 * </form>
 */
