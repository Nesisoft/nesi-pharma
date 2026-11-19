import { describe, it, expect, vi } from 'vitest';
import { createUpdateFlow } from '../../../electron/updateFlow.js';

// The update steps (electron/updater.js wires them to electron-updater)
function setup({ download = true, install = true } = {}) {
  const deps = {
    askDownload: vi.fn(async () => download),
    askInstall: vi.fn(async () => install),
    download: vi.fn(() => Promise.resolve()),
    install: vi.fn(async () => {}),
    tell: vi.fn(),
    notify: vi.fn(),
  };
  return { deps, flow: createUpdateFlow(deps) };
}

describe('An update', () => {
  it('is downloaded once after "Download", then "Restart Now" installs it', async () => {
    const { deps, flow } = setup();

    expect(await flow.available('1.3.0')).toBe('download');
    expect(deps.download).toHaveBeenCalledTimes(1);
    expect(flow.getState()).toMatchObject({ phase: 'downloading', version: '1.3.0', percent: 0 });

    flow.progress(42.4);
    expect(deps.notify).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'downloading', percent: 42.4 }));

    expect(await flow.downloaded('1.3.0')).toBe(true);
    expect(deps.askInstall).toHaveBeenCalledWith('1.3.0');
    expect(deps.install).toHaveBeenCalledTimes(1);
  });

  it('is not downloaded a second time by another check while it downloads (the 1.1.0 failure)', async () => {
    const { deps, flow } = setup();
    await flow.available('1.3.0');
    flow.progress(60);

    // Help > Check for Updates again: says so, no new question, no new download
    expect(await flow.available('1.3.0', { manual: true })).toBe('downloading');
    expect(deps.tell).toHaveBeenCalledWith(expect.stringMatching(/1\.3\.0 is already downloading \(60%\)/));
    // The silent check at start-up says nothing
    expect(await flow.available('1.3.0')).toBe('downloading');
    expect(deps.tell).toHaveBeenCalledTimes(1);
    expect(deps.askDownload).toHaveBeenCalledTimes(1);
    expect(deps.download).toHaveBeenCalledTimes(1);
    // Nor by the window's Download button
    expect(flow.startDownload()).toBe(false);
    expect(deps.download).toHaveBeenCalledTimes(1);
  });

  it('asks "Restart Now" again at a later check once downloaded, without downloading again', async () => {
    const { deps, flow } = setup({ install: false });
    await flow.available('1.3.0');
    await flow.downloaded('1.3.0');
    expect(deps.install).not.toHaveBeenCalled();

    deps.askInstall.mockResolvedValueOnce(true);
    expect(await flow.available('1.3.0', { manual: true })).toBe('downloaded');

    expect(deps.askInstall).toHaveBeenCalledTimes(2);
    expect(deps.install).toHaveBeenCalledTimes(1);
    expect(deps.download).toHaveBeenCalledTimes(1);
  });

  it('asks one question at a time', async () => {
    const { deps, flow } = setup();
    let answer;
    deps.askDownload.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));

    const first = flow.available('1.3.0');
    // Another check while the first question is still open
    expect(await flow.available('1.3.0', { manual: true })).toBe('later');
    expect(deps.askDownload).toHaveBeenCalledTimes(1);

    answer(true);
    expect(await first).toBe('download');
    expect(deps.download).toHaveBeenCalledTimes(1);
  });

  it('can be downloaded again after a failed download', async () => {
    const { deps, flow } = setup();
    await flow.available('1.3.0');

    flow.failed('Network error. Please check your internet connection and try again.');
    expect(flow.getState()).toMatchObject({ phase: 'failed', message: expect.stringMatching(/Network error/) });

    expect(flow.startDownload()).toBe(true);
    expect(deps.download).toHaveBeenCalledTimes(2);
    expect(flow.getState().phase).toBe('downloading');
  });

  it('ignores a failed check when nothing is downloading', () => {
    const { flow } = setup();
    flow.failed('Could not check');
    expect(flow.getState().phase).toBe('idle');
  });

  it('asks nothing while the app closes (it installs on quit)', async () => {
    const { deps, flow } = setup();
    expect(await flow.available('1.3.0', { ask: false })).toBe('later');
    expect(deps.askDownload).not.toHaveBeenCalled();

    await flow.available('1.3.0');
    expect(await flow.downloaded('1.3.0', { ask: false })).toBe(false);
    expect(deps.askInstall).not.toHaveBeenCalled();
    expect(flow.getState().phase).toBe('downloaded');
  });

  it('nothing happens after "Later"', async () => {
    const { deps, flow } = setup({ download: false });
    expect(await flow.available('1.3.0')).toBe('later');
    expect(deps.download).not.toHaveBeenCalled();
    expect(flow.getState().phase).toBe('idle');
  });
});
