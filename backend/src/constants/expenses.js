/**
 * Expense categories and payment methods (1.5.0). Shared with the app
 * (src/pages/Expenses.jsx): no imports.
 */

export const EXPENSE_CATEGORIES = Object.freeze({
  rent: 'Rent',
  utilities: 'Electricity and water',
  salaries: 'Salaries and wages',
  transport: 'Transport and fuel',
  supplies: 'Cleaning and office supplies',
  repairs: 'Repairs and maintenance',
  communication: 'Phone and internet',
  licences: 'Licences, permits and taxes',
  bank_charges: 'Bank and MoMo charges',
  marketing: 'Marketing',
  other: 'Other',
});

export const EXPENSE_PAYMENT_METHODS = Object.freeze({
  cash: 'Cash',
  mobile_money: 'Mobile Money',
  bank_transfer: 'Bank transfer',
  card: 'Card',
  cheque: 'Cheque',
});
