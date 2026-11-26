import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  formatChange,
  parseCountInput,
  isOpenStockTake,
  startStockTake,
  getOpenStockTake,
  saveCountLine,
  approveStockTake,
  submitStockTake,
  checkStockHistory,
} from '../stockTakes';

vi.mock('../../api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

import { api } from '../../api/client';

describe('Stock takes service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a difference with its sign', () => {
    expect(formatChange(2)).toBe('+2');
    expect(formatChange(-1.5)).toBe('-1.5');
    expect(formatChange(0)).toBe('0');
    expect(formatChange(null)).toBe('');
  });

  it('reads a count box as the server takes it', () => {
    expect(parseCountInput('')).toBeNull();
    expect(parseCountInput(' 12 ')).toBe(12);
    expect(parseCountInput('2.5')).toBe(2.5);
    expect(parseCountInput('-1')).toBeUndefined();
    expect(parseCountInput('1.234')).toBeUndefined();
    expect(parseCountInput('abc')).toBeUndefined();
  });

  it('tells open stock takes', () => {
    expect(isOpenStockTake({ status: 'counting' })).toBe(true);
    expect(isOpenStockTake({ status: 'submitted' })).toBe(true);
    expect(isOpenStockTake({ status: 'approved' })).toBe(false);
    expect(isOpenStockTake(null)).toBe(false);
  });

  it('starts a stock take with the server\'s names', async () => {
    api.post.mockResolvedValue({ data: { id: 'st-1' } });
    expect(await startStockTake({ blind: true, categoryId: 'c1', includeEmpty: true, notes: 'Month end' })).toEqual({ id: 'st-1' });
    expect(api.post).toHaveBeenCalledWith('/stock-takes', { blind: true, category_id: 'c1', include_empty: true, notes: 'Month end' });
  });

  it('finds the open stock take, or none', async () => {
    api.get.mockResolvedValueOnce({ data: [{ id: 'st-1', status: 'counting' }] });
    expect(await getOpenStockTake()).toEqual({ id: 'st-1', status: 'counting' });
    expect(api.get).toHaveBeenCalledWith('/stock-takes', { status: 'open', limit: 1 });
    api.get.mockResolvedValueOnce({ data: [] });
    expect(await getOpenStockTake()).toBeNull();
  });

  it('saves a count and sends the actions', async () => {
    api.put.mockResolvedValue({ data: { id: 'l1', counted_quantity: 3 } });
    await saveCountLine('st-1', 'l1', { counted_quantity: 3 });
    expect(api.put).toHaveBeenCalledWith('/stock-takes/st-1/lines/l1', { counted_quantity: 3 });

    api.post.mockResolvedValue({ data: { status: 'approved' } });
    await approveStockTake('st-1', 'Looks right');
    expect(api.post).toHaveBeenCalledWith('/stock-takes/st-1/approve', { notes: 'Looks right' });
    await submitStockTake('st-1');
    expect(api.post).toHaveBeenCalledWith('/stock-takes/st-1/submit', {});
  });

  it('checks the stock history', async () => {
    api.get.mockResolvedValue({ data: { differences_count: 0 } });
    expect(await checkStockHistory()).toEqual({ differences_count: 0 });
    expect(api.get).toHaveBeenCalledWith('/inventory/reconciliation', {});
  });
});
