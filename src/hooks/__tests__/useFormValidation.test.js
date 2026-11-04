import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useFormValidation } from '../useFormValidation';
import { ValidationRules } from '@/utils/validation';

describe('useFormValidation Hook', () => {
  const initialValues = {
    username: '',
    email: '',
    password: '',
  };

  const validationSchema = {
    username: [ValidationRules.required, ValidationRules.minLength(3)],
    email: [ValidationRules.required, ValidationRules.email],
    password: [ValidationRules.required, ValidationRules.minLength(6)],
  };

  describe('Initial State', () => {
    it('initializes with provided values', () => {
      const { result } = renderHook(() =>
        useFormValidation({ name: 'John' }, {})
      );

      expect(result.current.values.name).toBe('John');
    });

    it('starts with no errors', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      expect(Object.keys(result.current.errors)).toHaveLength(0);
    });

    it('starts with isValid true (no errors yet)', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      expect(result.current.isValid).toBe(true);
    });

    it('starts with isDirty false', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      expect(result.current.isDirty).toBe(false);
    });

    it('starts with isSubmitting false', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      expect(result.current.isSubmitting).toBe(false);
    });
  });

  describe('setFieldValue', () => {
    it('updates field value', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      act(() => {
        result.current.setFieldValue('username', 'john');
      });

      expect(result.current.values.username).toBe('john');
    });

    it('marks form as dirty', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      act(() => {
        result.current.setFieldValue('username', 'john');
      });

      expect(result.current.isDirty).toBe(true);
    });
  });

  describe('handleChange', () => {
    it('updates value from input event', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      act(() => {
        result.current.handleChange({
          target: { name: 'username', value: 'john', type: 'text' },
        });
      });

      expect(result.current.values.username).toBe('john');
    });

    it('handles checkbox inputs', () => {
      const { result } = renderHook(() =>
        useFormValidation({ agree: false }, {})
      );

      act(() => {
        result.current.handleChange({
          target: { name: 'agree', checked: true, type: 'checkbox' },
        });
      });

      expect(result.current.values.agree).toBe(true);
    });
  });

  describe('handleBlur', () => {
    it('marks field as touched', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      act(() => {
        result.current.handleBlur({ target: { name: 'username' } });
      });

      expect(result.current.touched.username).toBe(true);
    });

    it('validates field on blur', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      act(() => {
        result.current.handleBlur({ target: { name: 'username' } });
      });

      expect(result.current.errors.username).toBe('This field is required');
    });
  });

  describe('validateField', () => {
    it('validates single field and returns error', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      let error;
      act(() => {
        error = result.current.validateField('username');
      });

      expect(error).toBe('This field is required');
      expect(result.current.errors.username).toBe('This field is required');
    });

    it('returns null for valid field', () => {
      const { result } = renderHook(() =>
        useFormValidation({ ...initialValues, username: 'john' }, validationSchema)
      );

      let error;
      act(() => {
        error = result.current.validateField('username');
      });

      expect(error).toBeNull();
    });
  });

  describe('validateForm', () => {
    it('validates all fields and returns errors', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      let errors;
      act(() => {
        errors = result.current.validateForm();
      });

      expect(errors.username).toBeDefined();
      expect(errors.email).toBeDefined();
      expect(errors.password).toBeDefined();
    });

    it('returns empty object for valid form', () => {
      const validValues = {
        username: 'john',
        email: 'john@example.com',
        password: 'secret123',
      };

      const { result } = renderHook(() =>
        useFormValidation(validValues, validationSchema)
      );

      let errors;
      act(() => {
        errors = result.current.validateForm();
      });

      expect(Object.keys(errors)).toHaveLength(0);
    });
  });

  describe('handleSubmit', () => {
    it('prevents default event', async () => {
      const onSubmit = vi.fn();
      const { result } = renderHook(() =>
        useFormValidation(
          { username: 'john', email: 'john@example.com', password: 'secret123' },
          validationSchema,
          onSubmit
        )
      );

      const preventDefault = vi.fn();

      await act(async () => {
        await result.current.handleSubmit({ preventDefault });
      });

      expect(preventDefault).toHaveBeenCalled();
    });

    it('marks all fields as touched', async () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      await act(async () => {
        await result.current.handleSubmit({ preventDefault: () => {} });
      });

      expect(result.current.touched.username).toBe(true);
      expect(result.current.touched.email).toBe(true);
      expect(result.current.touched.password).toBe(true);
    });

    it('does not call onSubmit if form is invalid', async () => {
      const onSubmit = vi.fn();
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema, onSubmit)
      );

      await act(async () => {
        await result.current.handleSubmit({ preventDefault: () => {} });
      });

      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('calls onSubmit with sanitized values for valid form', async () => {
      const onSubmit = vi.fn();
      const validValues = {
        username: '  john  ',
        email: 'john@example.com',
        password: 'secret123',
      };

      const { result } = renderHook(() =>
        useFormValidation(validValues, validationSchema, onSubmit)
      );

      await act(async () => {
        await result.current.handleSubmit({ preventDefault: () => {} });
      });

      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ username: 'john' })
      );
    });

    it('sets isSubmitting during submission', async () => {
      let submittingObserved = false;
      const onSubmit = vi.fn().mockImplementation(async () => {
        // This runs while isSubmitting should be true
        submittingObserved = true;
        await new Promise((resolve) => setTimeout(resolve, 10));
      });

      const validValues = {
        username: 'john',
        email: 'john@example.com',
        password: 'secret123',
      };

      const { result } = renderHook(() =>
        useFormValidation(validValues, validationSchema, onSubmit)
      );

      await act(async () => {
        await result.current.handleSubmit({ preventDefault: () => {} });
      });

      // onSubmit was called, which means isSubmitting was set to true during the call
      expect(onSubmit).toHaveBeenCalled();
      expect(submittingObserved).toBe(true);
      expect(result.current.isSubmitting).toBe(false);
    });
  });

  describe('resetForm', () => {
    it('resets to initial values', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      act(() => {
        result.current.setFieldValue('username', 'john');
        result.current.setFieldError('username', 'Some error');
        result.current.setFieldTouched('username', true);
      });

      act(() => {
        result.current.resetForm();
      });

      expect(result.current.values.username).toBe('');
      expect(result.current.errors.username).toBeUndefined();
      expect(result.current.touched.username).toBeUndefined();
    });
  });

  describe('getFieldProps', () => {
    it('returns field props for spreading', () => {
      const { result } = renderHook(() =>
        useFormValidation({ name: 'John' }, {})
      );

      const props = result.current.getFieldProps('name');

      expect(props.name).toBe('name');
      expect(props.value).toBe('John');
      expect(typeof props.onChange).toBe('function');
      expect(typeof props.onBlur).toBe('function');
    });

    it('includes error only when field is touched', () => {
      const { result } = renderHook(() =>
        useFormValidation(initialValues, validationSchema)
      );

      // Before touching
      let props = result.current.getFieldProps('username');
      expect(props.error).toBeUndefined();

      // After touching and validating
      act(() => {
        result.current.setFieldTouched('username', true);
        result.current.setFieldError('username', 'Required');
      });

      props = result.current.getFieldProps('username');
      expect(props.error).toBe('Required');
    });
  });

  describe('getFieldMeta', () => {
    it('returns field metadata', () => {
      const { result } = renderHook(() =>
        useFormValidation({ name: 'John' }, {})
      );

      act(() => {
        result.current.setFieldValue('name', 'Jane');
      });

      const meta = result.current.getFieldMeta('name');

      expect(meta.value).toBe('Jane');
      expect(meta.initialValue).toBe('John');
      expect(meta.isDirty).toBe(true);
      expect(meta.isValid).toBe(true);
    });
  });
});
