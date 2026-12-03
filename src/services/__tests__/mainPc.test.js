import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  isTill,
  canConnectToMainPc,
  pairWithMainPc,
  disconnectFromMainPc,
  getTillInfo,
  codeAsTyped,
  canSendPairing,
  mainPcProblem,
} from '../mainPc';

// A PC using the main PC's data (LAN part 3): what the screens ask the
// desktop app and what they say. The desktop app's side: electron/tillMode.js
// (src/config/__tests__/tillClient.test.js).

afterEach(() => {
  delete window.electronAPI;
});

describe('Asking the desktop app', () => {
  it('knows whether this PC uses the main PC, and can pair only in the desktop app', async () => {
    expect(isTill()).toBe(false);
    expect(canConnectToMainPc()).toBe(false);
    expect(await getTillInfo()).toMatchObject({ tillMode: false, mainPc: null });
    window.electronAPI = { tillMode: true, pairWithMainPc: vi.fn() };
    expect(isTill()).toBe(true);
    expect(canConnectToMainPc()).toBe(true);
  });

  it('pairs with the code typed, and gives back the desktop app\'s refusal', async () => {
    const pair = vi.fn().mockResolvedValueOnce({ ok: true, info: { address: '192.168.1.20:47821' } });
    pair.mockResolvedValueOnce({ ok: false, code: 'WRONG_CODE', message: 'That code doesn\'t match' });
    window.electronAPI = { pairWithMainPc: pair };
    expect(await pairWithMainPc({ address: '192.168.1.20', code: 'AB1CD-EF0GH', name: 'Till 2' })).toEqual({ address: '192.168.1.20:47821' });
    expect(pair).toHaveBeenCalledWith({ address: '192.168.1.20', code: 'AB1CD-EF0GH', name: 'Till 2' });
    await expect(pairWithMainPc({ address: 'x', code: 'y' })).rejects.toMatchObject({ code: 'WRONG_CODE', message: 'That code doesn\'t match' });
  });

  it('says so when it couldn\'t stop using the main PC', async () => {
    window.electronAPI = { disconnectFromMainPc: vi.fn(async () => ({ ok: false })) };
    await expect(disconnectFromMainPc()).rejects.toThrow(/Could not stop/);
  });
});

describe('The pairing form', () => {
  it('shows the code as the main PC does while it is typed', () => {
    expect(codeAsTyped('ab1cd')).toBe('AB1CD');
    expect(codeAsTyped('ab1cdef0gh')).toBe('AB1CD-EF0GH');
    expect(codeAsTyped('ab1cd ef0gh')).toBe('AB1CD-EF0GH');
    expect(codeAsTyped('AB1CD-EF0GH-XYZ')).toBe('AB1CD-EF0GH');
    expect(codeAsTyped(null)).toBe('');
  });

  it('can be sent with an address and the whole code', () => {
    expect(canSendPairing({ address: '192.168.1.20', code: 'AB1CD-EF0GH' })).toBe(true);
    expect(canSendPairing({ address: ' ', code: 'AB1CD-EF0GH' })).toBe(false);
    expect(canSendPairing({ address: '192.168.1.20', code: 'AB1CD-EF0G' })).toBe(false);
  });
});

describe('When the main PC can\'t be used', () => {
  it('says nothing while it works', () => {
    expect(mainPcProblem(null)).toBeNull();
    expect(mainPcProblem({ state: 'connected' })).toBeNull();
  });

  it('says what to check when it doesn\'t answer, and that nothing can be sold', () => {
    const problem = mainPcProblem({ state: 'unreachable', message: 'ECONNREFUSED' }, { address: '192.168.1.20:47821' });
    expect(problem.title).toBe('Can\'t reach the main PC');
    expect(problem.message).toMatch(/\(192\.168\.1\.20:47821\)/);
    expect(problem.message).toMatch(/Nothing can be sold on this PC/);
    expect(problem.pairAgain).toBe(false);
  });

  it('offers pairing again when the main PC no longer knows this PC or isn\'t the same PC', () => {
    expect(mainPcProblem({ state: 'removed', message: 'This PC isn\'t paired.' })).toMatchObject({ pairAgain: true, title: expect.stringMatching(/isn't paired/) });
    expect(mainPcProblem({ state: 'certificate-changed' }, { address: '192.168.1.20:47821' })).toMatchObject({
      pairAgain: true,
      message: expect.stringMatching(/ask whoever looks after your PCs/),
    });
  });

  it('shows the main PC\'s own words for the plan and the version, offering updates for the version', () => {
    expect(mainPcProblem({ state: 'not-in-plan', message: 'The pharmacy\'s plan doesn\'t include Multi-PC (LAN).' }).message).toBe(
      'The pharmacy\'s plan doesn\'t include Multi-PC (LAN).'
    );
    const version = mainPcProblem({ state: 'version-differs', message: 'This PC has 1.6.0 and the main PC has 1.7.0.' });
    expect(version).toMatchObject({ update: true, message: 'This PC has 1.6.0 and the main PC has 1.7.0.' });
  });
});
