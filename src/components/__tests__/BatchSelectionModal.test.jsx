import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// The common components pull in the theme store, which reads matchMedia at import time
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
});

import { BatchSelectionModal } from '../features/BatchSelectionModal';

const strip = { id: 'strip', name: 'Strip', size: 10, selling_price: null };
const pack = { id: 'pack', name: 'Pack', size: 100, selling_price: 20 };
const product = {
  id: 'p1',
  name: 'Paracetamol',
  unit_of_measure: 'Tablet',
  stock: 280,
  packs: [strip, pack],
  batches: [
    { inventory_id: 'b1', batch_number: 'EARLY', expiry_date: '2099-01-31', stock: 250, price: 0.25 },
    { inventory_id: 'b2', batch_number: 'SMALL', expiry_date: '2099-06-30', stock: 30, price: 0.3 },
  ],
};

describe('The till\'s batch picker in packs', () => {
  it('sells a chosen batch by the pack, never more packs than it holds', () => {
    const onSelectBatch = vi.fn();
    render(<BatchSelectionModal isOpen onClose={() => {}} product={product} onSelectBatch={onSelectBatch} />);
    expect(screen.getByText(/2 Pack \+ 8 Strip/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Batch: EARLY'));
    const unit = screen.getByLabelText('Unit for batch EARLY');
    fireEvent.change(unit, { target: { value: 'pack' } });
    // 250 tablets hold 2 Packs: 5 is cut to 2
    fireEvent.change(screen.getByDisplayValue('1'), { target: { value: '5' } });
    expect(screen.getByDisplayValue('2')).toBeInTheDocument();
    expect(screen.getByText('Add to Cart (200 Tablet)')).toBeInTheDocument();
    expect(screen.getByText(/GHS 40\.00/)).toBeInTheDocument();

    // A batch of 30 tablets offers Strips, not Packs
    fireEvent.click(screen.getByText('Batch: SMALL'));
    const small = screen.getByLabelText('Unit for batch SMALL');
    expect([...small.options].map((option) => option.value)).toEqual(['', 'strip']);
    fireEvent.change(small, { target: { value: 'strip' } });

    fireEvent.click(screen.getByText('Add to Cart (210 Tablet)'));
    expect(onSelectBatch).toHaveBeenCalledWith([
      expect.objectContaining({ inventory_id: 'b1', quantity: 2, pack }),
      expect.objectContaining({ inventory_id: 'b2', quantity: 1, pack: strip }),
    ]);
  });
});
