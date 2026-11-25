// Shared settings for SearchSelect pickers (src/components/common/SearchSelect.jsx)
import api from '@/api/client';
import { formatCurrency } from '@/utils/money';

// Active rows, by name (products, suppliers)
export const ACTIVE_BY_NAME = Object.freeze({ status: 'active', sort: 'name' });

// Customers: shown by name, with their phone and any store credit below
export const customerLabel = (customer) => customer?.full_name || '';
export function customerDetail(customer) {
  if (!customer) return '';
  const credit = Number(customer.store_credit) || 0;
  return [customer.phone, credit > 0 ? `Store credit ${formatCurrency(credit)}` : null].filter(Boolean).join(' · ');
}

// "Amoxicillin 500mg (Amoxicillin)": the name, then the generic name if any
export function productLabel(product) {
  if (!product) return '';
  return product.generic_name ? `${product.name} (${product.generic_name})` : product.name;
}

/**
 * The active product with this barcode (its own or one of its extra
 * barcodes), or null. Asks the server, so it finds every product, not only
 * those loaded on the page.
 */
export async function findProductByBarcode(barcode) {
  const code = String(barcode || '').trim();
  if (!code) return null;
  const response = await api.get('/products', { barcode: code, status: 'active', limit: 1 });
  return response?.data?.[0] || null;
}
