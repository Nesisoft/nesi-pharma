import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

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
vi.mock('@/services/branches', () => ({
  getBranch: vi.fn(),
  listAllBranches: vi.fn(),
  listBranchPcs: vi.fn(),
  createBranch: vi.fn(),
  updateBranch: vi.fn(),
  makeBranchPcCode: vi.fn(),
}));

import toast from 'react-hot-toast';
import { getBranch, listAllBranches, listBranchPcs, createBranch, updateBranch, makeBranchPcCode } from '@/services/branches';
import { BranchesSettings } from '../BranchesSettings';

const BRANCHES = [
  { id: 'main', name: 'Accra Central', code: 'ACC', is_active: 1, address: 'Ring Road' },
  { id: 'ksi', name: 'Kumasi', code: 'KSI', is_active: 1 },
  { id: 'tml', name: 'Tamale', code: null, is_active: 1 },
  { id: 'old', name: 'Old Branch', code: 'OLD', is_active: 0 },
];
const PCS = [
  { branchId: 'main', pcs: [{ id: 'd1', name: 'FRONT-DESK', lastSeenAt: '2026-12-08T10:00:00.000Z', branchCount: 2 }], codeExpiresAt: null },
  { branchId: 'ksi', pcs: [], codeExpiresAt: null },
  { branchId: 'tml', pcs: [], codeExpiresAt: null },
  { branchId: 'old', pcs: [], codeExpiresAt: null },
];

const rowOf = (id) => screen.findByTestId(`branch-${id}`);

describe('BranchesSettings (the cloud: Settings > Branches)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listAllBranches.mockResolvedValue(BRANCHES);
    listBranchPcs.mockResolvedValue(PCS);
  });

  it("shows each branch's PC, and offers a code only to an active branch with a code and no PC", async () => {
    render(<BranchesSettings />);
    const main = await rowOf('main');
    expect(within(main).getByText('FRONT-DESK')).toBeInTheDocument();
    expect(within(main).getByText('Main PC')).toBeInTheDocument();
    expect(within(main).queryByRole('button', { name: /Set Up a PC/ })).toBeNull();

    const kumasi = await rowOf('ksi');
    expect(within(kumasi).getByText(/No PC: works here on the cloud/)).toBeInTheDocument();
    expect(within(kumasi).getByRole('button', { name: /Set Up a PC/ })).toBeEnabled();

    const tamale = await rowOf('tml');
    expect(within(tamale).getByRole('button', { name: /Set Up a PC/ })).toBeDisabled();
    expect(within(tamale).getByText(/Give it a code first/)).toBeInTheDocument();

    const old = await rowOf('old');
    expect(within(old).getByText('Switched off')).toBeInTheDocument();
    expect(within(old).queryByRole('button', { name: /Set Up a PC/ })).toBeNull();
  });

  it('shows the code once, with the pharmacy code and what to do on the new PC', async () => {
    makeBranchPcCode.mockResolvedValue({
      code: 'ABCD-EFGH-JKMN-PQRS',
      expiresAt: '2026-12-09T10:00:00.000Z',
      pharmacyCode: 'agnes-pharmacy',
      branch: { id: 'ksi', name: 'Kumasi', code: 'KSI' },
    });
    render(<BranchesSettings />);
    fireEvent.click(within(await rowOf('ksi')).getByRole('button', { name: /Set Up a PC/ }));

    await waitFor(() => expect(makeBranchPcCode).toHaveBeenCalledWith('ksi'));
    expect(await screen.findByText("Set up Kumasi's PC")).toBeInTheDocument();
    expect(screen.getByTestId('pc-pharmacy-code')).toHaveTextContent('agnes-pharmacy');
    expect(screen.getByTestId('pc-branch-code')).toHaveTextContent('ABCD-EFGH-JKMN-PQRS');
    expect(screen.getByText(/Join your pharmacy's cloud/)).toBeInTheDocument();
    expect(screen.getByText(/shown once, works once, and runs out after 24 hours/)).toBeInTheDocument();
    // The list again, with the code that can still be used
    expect(listBranchPcs).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('pc-branch-code')).toBeNull();
  });

  it("says why the cloud wouldn't make a code", async () => {
    makeBranchPcCode.mockRejectedValue(new Error("Kumasi's sales, stock and cash are already made on a PC that syncs with the cloud"));
    render(<BranchesSettings />);
    fireEvent.click(within(await rowOf('ksi')).getByRole('button', { name: /Set Up a PC/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/already made on a PC/)));
    expect(screen.queryByTestId('pc-branch-code')).toBeNull();
  });

  it('adds a branch, suggesting a code from its name', async () => {
    createBranch.mockResolvedValue({ id: 'tma', name: 'Tema Harbour', code: 'TEM' });
    render(<BranchesSettings />);
    await rowOf('main');
    fireEvent.click(screen.getByRole('button', { name: /Add Branch/ }));

    fireEvent.change(screen.getByPlaceholderText('Accra Central'), { target: { value: 'Tema Harbour' } });
    expect(screen.getByPlaceholderText('ACC')).toHaveValue('TEM');
    fireEvent.change(screen.getByPlaceholderText('ACC'), { target: { value: 'tem' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Branch' }).at(-1));

    await waitFor(() => expect(createBranch).toHaveBeenCalledWith({ name: 'Tema Harbour', code: 'TEM', address: null, phone: null }));
    expect(toast.success).toHaveBeenCalledWith('Tema Harbour added');
    await waitFor(() => expect(listAllBranches).toHaveBeenCalledTimes(2));
  });

  it("edits a branch, keeping a code its document numbers carry", async () => {
    getBranch.mockResolvedValue({ ...BRANCHES[1], code_fixed: true });
    updateBranch.mockResolvedValue({ ...BRANCHES[1], name: 'Kumasi Adum' });
    render(<BranchesSettings />);
    fireEvent.click(within(await rowOf('ksi')).getByRole('button', { name: /Edit/ }));

    expect(await screen.findByText('Edit Kumasi')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('ACC')).toBeDisabled();
    expect(screen.getByText(/can't change: printed numbers never change/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Accra Central'), { target: { value: 'Kumasi Adum' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateBranch).toHaveBeenCalledWith('ksi', { name: 'Kumasi Adum', address: null, phone: null, is_active: true }));
    expect(toast.success).toHaveBeenCalledWith('Kumasi Adum saved');
  });

  it("says when the branches can't be loaded", async () => {
    listBranchPcs.mockRejectedValue(new Error('Network down'));
    render(<BranchesSettings />);
    expect(await screen.findByText('Network down')).toBeInTheDocument();
  });
});
