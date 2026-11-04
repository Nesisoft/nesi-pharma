import React from 'react';
import { render } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';

/**
 * Custom render function that wraps components with common providers
 */
export function renderWithProviders(ui, options = {}) {
  const { route = '/', ...renderOptions } = options;

  window.history.pushState({}, 'Test page', route);

  function Wrapper({ children }) {
    return <BrowserRouter>{children}</BrowserRouter>;
  }

  return {
    ...render(ui, { wrapper: Wrapper, ...renderOptions }),
  };
}

/**
 * Create a mock API response
 */
export function mockApiResponse(data, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(data),
  });
}

/**
 * Create a mock API error response
 */
export function mockApiError(message, code = 'API_ERROR', status = 400) {
  return Promise.resolve({
    ok: false,
    status,
    json: () =>
      Promise.resolve({
        error: { message, code },
      }),
  });
}

/**
 * Wait for async operations to complete
 */
export function waitForAsync() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Mock user data factory
 */
export function createMockUser(overrides = {}) {
  return {
    id: 1,
    username: 'testuser',
    name: 'Test User',
    email: 'test@example.com',
    role: 'cashier',
    is_active: true,
    password_reset_required: false,
    ...overrides,
  };
}

/**
 * Mock product data factory
 */
export function createMockProduct(overrides = {}) {
  return {
    id: 1,
    name: 'Test Product',
    generic_name: 'Test Generic',
    sku: 'TST-001',
    barcode: '1234567890123',
    category_id: 1,
    unit_price: 10.0,
    cost_price: 8.0,
    reorder_level: 10,
    is_active: true,
    requires_prescription: false,
    ...overrides,
  };
}

/**
 * Mock sale data factory
 */
export function createMockSale(overrides = {}) {
  return {
    id: 1,
    sale_number: 'SL-001',
    customer_id: null,
    subtotal: 100.0,
    discount_amount: 0,
    total_amount: 100.0,
    payment_method: 'cash',
    is_mixed_payment: false,
    amount_tendered: 100.0,
    change_amount: 0,
    status: 'completed',
    ...overrides,
  };
}

export * from '@testing-library/react';
