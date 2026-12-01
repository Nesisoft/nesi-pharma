import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSupplierReturn, applySupplierCredit, createExpense, getOpenInvoices, getPayablesAging, AGING_COLUMNS, EXPENSE_CATEGORIES } from '../accountsPayable';

vi.mock('../../api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '../../api/client';

describe('Accounts payable service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists the aging columns in order and the shared expense categories', () => {
    expect(AGING_COLUMNS.map((column) => column.key)).toEqual(['current', 'days_1_30', 'days_31_60', 'days_61_90', 'over_90']);
    expect(EXPENSE_CATEGORIES.utilities).toBe('Electricity and water');
  });

  it('asks for the aging on a day, or today', async () => {
    api.get.mockResolvedValue({ data: { suppliers: [] } });
    await getPayablesAging('2026-11-30');
    expect(api.get).toHaveBeenCalledWith('/supplier-invoices/aging', { as_of: '2026-11-30' });
    await getPayablesAging('');
    expect(api.get).toHaveBeenLastCalledWith('/supplier-invoices/aging', {});
  });

  it('sends a return with the server\'s names, leaving out a blank unit cost', async () => {
    api.post.mockResolvedValue({ data: { id: 'r1' } });
    await createSupplierReturn({
      supplierId: 's1',
      reason: 'Short expiry',
      creditNoteNumber: '',
      lines: [
        { inventoryId: 'b1', quantity: '3', unitCost: '' },
        { inventoryId: 'b2', quantity: '1', unitCost: '2.5' },
        // In packs: quantity and credit per pack
        { inventoryId: 'b3', quantity: '2', unitCost: '17', packId: 'pack-100' },
      ],
      applyToInvoiceId: 'i1',
    });
    expect(api.post).toHaveBeenCalledWith('/supplier-returns', {
      supplier_id: 's1',
      reason: 'Short expiry',
      supplier_credit_note_number: undefined,
      notes: undefined,
      items: [
        { inventory_id: 'b1', quantity: 3 },
        { inventory_id: 'b2', quantity: 1, unit_cost: 2.5 },
        { inventory_id: 'b3', quantity: 2, unit_cost: 17, pack_id: 'pack-100' },
      ],
      apply_to_invoice_id: 'i1',
    });
  });

  it('applies credit and records expenses', async () => {
    api.post.mockResolvedValue({ data: {} });
    await applySupplierCredit('r1', 'i1');
    expect(api.post).toHaveBeenCalledWith('/supplier-returns/r1/apply', { invoice_id: 'i1' });
    await createExpense({ category: 'rent', description: 'Rent', amount: '800', paymentMethod: 'bank_transfer', paidFromTill: false });
    expect(api.post).toHaveBeenLastCalledWith('/expenses', expect.objectContaining({ category: 'rent', amount: 800, payment_method: 'bank_transfer', paid_from_till: false }));
  });

  it('lists a supplier\'s open invoices, oldest due first', async () => {
    api.get.mockResolvedValue({ data: [{ id: 'i1' }] });
    expect(await getOpenInvoices('s1')).toEqual([{ id: 'i1' }]);
    expect(api.get).toHaveBeenCalledWith('/supplier-invoices', { supplier_id: 's1', status: 'posted,partial', sort: 'due_date', limit: 100 });
  });
});
