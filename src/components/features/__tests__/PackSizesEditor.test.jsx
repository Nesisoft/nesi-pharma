import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// jsdom has no matchMedia; the theme code in components/common reads it on import
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
});

import { PackSizesEditor } from '../PackSizesEditor';
import { packRow } from '@/utils/packSizes';

const rows = () => [packRow({ id: 'b', name: 'Pack', size: 100, selling_price: 20, branch_price: 22.5 })];

describe('PackSizesEditor', () => {
  it('has no branch column for a pharmacy with one branch', () => {
    render(<PackSizesEditor rows={rows()} onChange={() => {}} unitName="Tablet" canEditPrices />);
    expect(screen.getByText('Price (blank: worked out)')).toBeInTheDocument();
    expect(screen.queryByText(/Price at/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('spinbutton')).toHaveLength(2);
  });

  it('sets the price at the user\'s branch beside the pharmacy\'s (2026-12-04)', () => {
    const onChange = vi.fn();
    render(<PackSizesEditor rows={rows()} onChange={onChange} unitName="Tablet" canEditPrices branchName="Tema" />);
    expect(screen.getByText('Pharmacy price')).toBeInTheDocument();
    expect(screen.getByText('Price at Tema')).toBeInTheDocument();

    const branchBox = screen.getByRole('spinbutton', { name: 'Pack 1 price at Tema' });
    expect(branchBox).toHaveValue(22.5);
    fireEvent.change(branchBox, { target: { value: '23' } });
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ branch_price: '23', selling_price: '20' })]);
  });

  it('needs the Change Selling Prices permission for both prices', () => {
    render(<PackSizesEditor rows={rows()} onChange={() => {}} unitName="Tablet" canEditPrices={false} branchName="Tema" />);
    expect(screen.getByRole('spinbutton', { name: 'Pack 1 price' })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: 'Pack 1 price at Tema' })).toBeDisabled();
  });
});
