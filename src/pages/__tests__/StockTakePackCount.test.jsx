import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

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

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock('@/hooks/useFeatures', () => ({ useFeatures: () => ({ isFeatureEnabled: () => true }) }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import { PackCountInput } from '../StockTake';

// A count line of a product sold by the tablet, in Strips of 10 and Packs of 100
const line = (counted = null) => ({
  id: 'line-1',
  product_name: 'Paracetamol',
  batch_number: 'B1',
  unit_of_measure: 'Tablet',
  packs: [
    { id: 'strip', name: 'Strip', size: 10 },
    { id: 'pack', name: 'Pack', size: 100 },
  ],
  counted_quantity: counted,
});

function renderCount(row, onSave) {
  render(
    <div>
      <PackCountInput line={row} onSave={onSave} />
      <button type="button">Elsewhere</button>
    </div>
  );
  return {
    packs: screen.getByLabelText('Packs of Paracetamol batch B1'),
    strips: screen.getByLabelText('Strips of Paracetamol batch B1'),
    loose: screen.getByLabelText('Loose Tablet of Paracetamol batch B1'),
    elsewhere: screen.getByText('Elsewhere'),
  };
}

describe('Counting in packs plus loose units', () => {
  let onSave;
  beforeEach(() => {
    onSave = vi.fn(async () => {});
  });

  it('adds the boxes up in tablets and saves once the focus leaves the line', async () => {
    const boxes = renderCount(line(), onSave);
    // Biggest pack first, then the loose units
    expect(screen.getAllByTestId('count-input')).toEqual([boxes.packs, boxes.strips, boxes.loose]);

    fireEvent.change(boxes.packs, { target: { value: '3' } });
    fireEvent.focusOut(boxes.packs, { relatedTarget: boxes.strips });
    fireEvent.change(boxes.strips, { target: { value: '2' } });
    fireEvent.focusOut(boxes.strips, { relatedTarget: boxes.loose });
    fireEvent.change(boxes.loose, { target: { value: '5' } });
    // Moving between the line's boxes saves nothing
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId('pack-count-total')).toHaveTextContent('= 325 Tablet');

    fireEvent.focusOut(boxes.loose, { relatedTarget: boxes.elsewhere });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'line-1' }), { counted_quantity: 325 }));
  });

  it('shows a saved count split into packs and saves nothing when it is unchanged', async () => {
    const boxes = renderCount(line(253), onSave);
    expect([boxes.packs.value, boxes.strips.value, boxes.loose.value]).toEqual(['2', '5', '3']);
    fireEvent.focusOut(boxes.loose, { relatedTarget: boxes.elsewhere });
    expect(onSave).not.toHaveBeenCalled();

    // Emptying every box takes the count back off
    for (const box of [boxes.packs, boxes.strips, boxes.loose]) fireEvent.change(box, { target: { value: '' } });
    fireEvent.focusOut(boxes.loose, { relatedTarget: boxes.elsewhere });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.anything(), { counted_quantity: null }));
  });

  it('refuses part of a pack', () => {
    const boxes = renderCount(line(), onSave);
    fireEvent.change(boxes.packs, { target: { value: '1.5' } });
    fireEvent.focusOut(boxes.packs, { relatedTarget: boxes.elsewhere });
    expect(onSave).not.toHaveBeenCalled();
    expect(boxes.packs.className).toMatch(/border-red-500/);
  });
});
