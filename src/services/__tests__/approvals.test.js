import { describe, it, expect, vi, beforeEach } from 'vitest';
import { requestApproval, needsApproval, needsPharmacist, APPROVER_TITLES } from '../approvals';
import { needsPharmacist as classNeedsPharmacist, needsPrescriptionOrPharmacist } from '../../utils/medicineClasses';
import { countToSend, countTotal, describeCount } from '../../utils/denominations';

vi.mock('../../api/client', () => ({
  api: { post: vi.fn() },
}));

import { api } from '../../api/client';

describe('Supervisor approvals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('asks the server with the supervisor\'s details', async () => {
    api.post.mockResolvedValue({ data: { approval_id: 'a1', approved_by_name: 'Ama' } });
    const approval = await requestApproval({ action: 'discount', username: ' ama ', password: 'secret', amount: 20 });
    expect(approval).toEqual({ approval_id: 'a1', approved_by_name: 'Ama' });
    expect(api.post).toHaveBeenCalledWith('/approvals', { action: 'discount', username: 'ama', password: 'secret', amount: 20, note: undefined });
  });

  it('tells refusals an approval can lift', () => {
    expect(needsApproval({ code: 'APPROVAL_REQUIRED' })).toBe(true);
    expect(needsApproval({ code: 'APPROVAL_INVALID' })).toBe(true);
    expect(needsApproval({ code: 'PRICE_CHANGED' })).toBe(false);
    expect(needsApproval(null)).toBe(false);
  });
});

describe('Pharmacist approvals and medicine classes', () => {
  it('tells a sale refused for want of a pharmacist, and who approves what', () => {
    expect(needsPharmacist({ code: 'PHARMACIST_REQUIRED' })).toBe(true);
    expect(needsPharmacist({ code: 'PHARMACIST_APPROVAL_INVALID' })).toBe(true);
    expect(needsPharmacist({ code: 'APPROVAL_REQUIRED' })).toBe(false);
    expect(APPROVER_TITLES.pharmacist).toBe('pharmacist');
    expect(APPROVER_TITLES.discount).toBe('supervisor');
  });

  it('applies the classes the way the till does', () => {
    expect(needsPrescriptionOrPharmacist({ medicine_class: 'POM' })).toBe(true);
    expect(needsPrescriptionOrPharmacist({ medicine_class: 'OTC', controlled_drug: 1 })).toBe(true);
    expect(needsPrescriptionOrPharmacist({ medicine_class: 'P' })).toBe(false);
    expect(classNeedsPharmacist({ medicine_class: 'P' })).toBe(true);
    expect(classNeedsPharmacist({ medicine_class: 'OTC', controlled_drug: 0 })).toBe(false);
  });
});

describe('Counting a drawer by notes and coins', () => {
  it('sends only the boxes filled in and adds them up in pesewas', () => {
    const counts = { n50: '2', n10: '', p50: '3', c1: '0' };
    expect(countToSend(counts)).toEqual({ n50: 2, p50: 3, c1: 0 });
    expect(countTotal(counts)).toBe(10150);
    expect(countTotal({})).toBe(0);
  });

  it('describes a saved count', () => {
    expect(describeCount({ n50: 2, p50: 3 })).toBe('GHS 50 note x 2, 50p coin x 3');
    expect(describeCount(null)).toBe('');
  });
});
