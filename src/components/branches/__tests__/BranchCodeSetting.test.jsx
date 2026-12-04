import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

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

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/services/branches', () => ({ getBranch: vi.fn(), setBranchCode: vi.fn() }));

import toast from 'react-hot-toast';
import { getBranch, setBranchCode } from '@/services/branches';
import { BranchCodeSetting } from '../BranchCodeSetting';

const YEAR = new Date().getFullYear();
const branch = (overrides = {}) => ({
  id: 'b1',
  name: 'Accra Central',
  code: null,
  code_fixed: false,
  suggested_code: 'ACC',
  ...overrides,
});

const codeBox = () => screen.getByRole('textbox', { name: /Branch Code/ });

describe('BranchCodeSetting (Settings > Pharmacy Info)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers the suggested code and shows the numbers it gives', async () => {
    getBranch.mockResolvedValue(branch());
    setBranchCode.mockResolvedValue(branch({ code: 'ACC', suggested_code: undefined }));
    render(<BranchCodeSetting branchId="b1" canEdit />);

    expect(await screen.findByDisplayValue('ACC')).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`numbered like SL-ACC-${YEAR}-0001 instead of SL-${YEAR}-0001`))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Save Branch Code/ }));
    await waitFor(() => expect(setBranchCode).toHaveBeenCalledWith('b1', 'ACC'));
    expect(toast.success).toHaveBeenCalledWith('Branch code ACC saved');
    // Saved: nothing left to save
    await waitFor(() => expect(screen.getByRole('button', { name: /Save Branch Code/ })).toBeDisabled());
  });

  it('keeps a typed code in capitals and says what is wrong with one', async () => {
    getBranch.mockResolvedValue(branch());
    setBranchCode.mockResolvedValue(branch({ code: 'KSI2', suggested_code: undefined }));
    render(<BranchCodeSetting branchId="b1" canEdit />);
    await screen.findByDisplayValue('ACC');

    fireEvent.change(codeBox(), { target: { value: '2ab' } });
    expect(screen.getByText(/starts with a letter/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save Branch Code/ })).toBeDisabled();

    fireEvent.change(codeBox(), { target: { value: 'ksi 2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Branch Code/ }));
    await waitFor(() => expect(setBranchCode).toHaveBeenCalledWith('b1', 'KSI2'));
  });

  it('removes a code no number carries yet', async () => {
    getBranch.mockResolvedValue(branch({ code: 'ACC', suggested_code: undefined }));
    setBranchCode.mockResolvedValue(branch());
    render(<BranchCodeSetting branchId="b1" canEdit />);
    await screen.findByDisplayValue('ACC');

    fireEvent.change(codeBox(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Branch Code' }));
    await waitFor(() => expect(setBranchCode).toHaveBeenCalledWith('b1', null));
    expect(toast.success).toHaveBeenCalledWith('Branch code removed');
  });

  it('shows the server\'s refusal', async () => {
    getBranch.mockResolvedValue(branch());
    setBranchCode.mockRejectedValue(Object.assign(new Error('Another branch of your pharmacy already has the code ACC. Choose another.'), { code: 'BRANCH_CODE_TAKEN' }));
    render(<BranchCodeSetting branchId="b1" canEdit />);
    await screen.findByDisplayValue('ACC');

    fireEvent.click(screen.getByRole('button', { name: /Save Branch Code/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Another branch of your pharmacy already has the code ACC. Choose another.'));
  });

  it('shows a code numbers carry as fixed, with nothing to change', async () => {
    getBranch.mockResolvedValue(branch({ code: 'ACC', code_fixed: true, suggested_code: undefined }));
    render(<BranchCodeSetting branchId="b1" canEdit />);

    expect(await screen.findByText(new RegExp(`\\(SL-ACC-${YEAR}-0001\\), so it can't change`))).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('only shows the code to users who are not administrators', async () => {
    getBranch.mockResolvedValue(branch());
    render(<BranchCodeSetting branchId="b1" canEdit={false} />);

    expect(await screen.findByText(`None (numbers like SL-${YEAR}-0001)`)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows nothing without a branch, or when the branch can\'t be read', async () => {
    const { container, rerender } = render(<BranchCodeSetting branchId={null} canEdit />);
    expect(container).toBeEmptyDOMElement();
    expect(getBranch).not.toHaveBeenCalled();

    getBranch.mockRejectedValue(new Error('offline'));
    rerender(<BranchCodeSetting branchId="b1" canEdit />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
