import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));

import api from '@/api/client';
import { SearchSelect } from '../common/SearchSelect';

// 45 suppliers on the server; the picker shows 20 at a time
const SUPPLIERS = Array.from({ length: 45 }, (_, n) => ({ id: `s${n}`, name: `Supplier ${String(n).padStart(2, '0')}` }));

function serve() {
  api.get.mockImplementation(async (path, params = {}) => {
    const one = /^\/suppliers\/(.+)$/.exec(path);
    if (one) return { success: true, data: SUPPLIERS.find((s) => s.id === one[1]) };
    const matches = SUPPLIERS.filter((s) => !params.search || s.name.includes(params.search));
    const start = (params.page - 1) * params.limit;
    return { success: true, data: matches.slice(start, start + params.limit), total: matches.length };
  });
}

describe('SearchSelect', () => {
  beforeEach(() => {
    api.get.mockReset();
    serve();
  });

  it('asks the server when opened, and loads more on request', async () => {
    render(<SearchSelect label="Supplier" path="/suppliers" params={{ status: 'active' }} value="" onChange={() => {}} />);

    fireEvent.focus(screen.getByRole('combobox'));

    expect(await screen.findByText('Supplier 00')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(20);
    expect(api.get).toHaveBeenCalledWith('/suppliers', { status: 'active', search: undefined, page: 1, limit: 20 });

    fireEvent.click(screen.getByText('Load more (25 more)'));
    expect(await screen.findByText('Supplier 39')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(40);
  });

  it('searches on the server and hands back the chosen row', async () => {
    const onChange = vi.fn();
    render(<SearchSelect path="/suppliers" name="supplier_id" value="" onChange={onChange} />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Supplier 44' } });
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith('/suppliers', { search: 'Supplier 44', page: 1, limit: 20 }));
    fireEvent.click(await screen.findByRole('option', { name: 'Supplier 44' }));

    expect(onChange).toHaveBeenCalledWith({ target: { name: 'supplier_id', value: 's44', item: SUPPLIERS[44] } });
  });

  it('opens again on a click after a choice, while the field still has focus', async () => {
    render(<SearchSelect path="/suppliers" value="" onChange={() => {}} />);
    const field = screen.getByRole('combobox');
    fireEvent.focus(field);
    fireEvent.click(await screen.findByRole('option', { name: 'Supplier 00' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.click(field);

    expect(await screen.findByRole('listbox')).toBeInTheDocument();
  });

  it('shows the label of a value set elsewhere, read by id', async () => {
    render(<SearchSelect path="/suppliers" value="s41" onChange={() => {}} />);

    await waitFor(() => expect(screen.getByRole('combobox')).toHaveValue('Supplier 41'));
    expect(api.get).toHaveBeenCalledWith('/suppliers/s41');
  });

  it('can be cleared, and keeps a form from submitting while required and empty', async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(<SearchSelect path="/suppliers" value="s3" onChange={onChange} required />);
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveValue('Supplier 03'));

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenCalledWith({ target: { name: undefined, value: '', item: null } });

    rerender(<SearchSelect path="/suppliers" value="" onChange={onChange} required />);
    const guard = container.querySelector('input[required]');
    expect(guard).not.toBeNull();
    expect(guard.checkValidity()).toBe(false);
  });
});
