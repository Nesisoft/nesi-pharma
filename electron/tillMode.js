/**
 * A PC that uses the main PC's data (LAN part 3, roadmap section 8): no
 * backend of its own; the page talks to the proxy (electron/tillProxy.js),
 * which forwards to the main PC pinned to its certificate
 * (electron/tillClient.js). main.js wires this to IPC and the window.
 *
 * The main PC is checked every 15 seconds (every 3 while there is a problem)
 * and after any request that found one; each change goes to onStatus, and
 * the window shows what's wrong and stops (no selling without the main PC,
 * the owner's decision: nothing is sold or numbered twice).
 */
import os from 'os';
import {
  PinnedAgent,
  readMainPc,
  writeMainPc,
  forgetMainPc,
  checkMainPc,
  pairWithMainPc,
  createMainPcMonitor,
  formatFingerprint,
  addressText,
} from './tillClient.js';
import { startTillProxy } from './tillProxy.js';

const UNREADABLE = {
  state: 'removed',
  message: 'This PC\'s connection to the main PC can\'t be read here (the data folder may have come from another PC or Windows user). Pair it again.',
};

/** This PC's name as Windows has it, offered as its name on the main PC */
export const computerName = () => {
  try {
    return os.hostname().slice(0, 60) || 'PC';
  } catch {
    return 'PC';
  }
};

/**
 * - dataDir: the data folder (main-pc.json)
 * - version: this app's version
 * - clientToken: the page's per-launch token (the proxy checks it)
 * - protect: { encrypt(text) -> base64 | null, decrypt(base64) -> text } (Electron's safeStorage)
 * - onStatus(status): the main PC's state changed (tillClient's states)
 */
export function createTillMode({ dataDir, version, clientToken, protect = {}, onStatus, log = () => {}, everyMs, problemMs, check = checkMainPc }) {
  let saved = null;
  let agent = null;
  let proxy = null;
  let monitor = null;

  const target = () => (saved?.host && saved.fingerprint && agent ? { host: saved.host, port: saved.port, agent, token: saved.token } : null);

  function useSaved(next) {
    agent?.destroy();
    saved = next;
    agent = next?.host && next.fingerprint ? new PinnedAgent(next.fingerprint) : null;
  }

  async function checkNow() {
    const where = target();
    if (!where || !saved.token) return { ...UNREADABLE, checkedAt: new Date().toISOString() };
    return check({ ...where, version });
  }

  function startMonitor() {
    monitor?.stop();
    monitor = createMainPcMonitor({
      check: checkNow,
      onChange: (status) => {
        log(`Main PC: ${status.state}${status.message ? ` (${status.message})` : ''}`);
        onStatus?.(status);
      },
      ...(everyMs ? { everyMs } : {}),
      ...(problemMs ? { problemMs } : {}),
    });
    return monitor.now();
  }

  return {
    /** main-pc.json is there: this PC uses a main PC */
    isConfigured: () => readMainPc(dataDir, protect) !== null,

    /** Running: the page's backend is the proxy */
    isOn: () => Boolean(proxy),

    /** The proxy's address (the page's backend), or null */
    baseUrl: () => proxy?.url ?? null,
    port: () => proxy?.port ?? null,

    /**
     * Starts the proxy and the checks; resolves once the main PC was asked
     * once, with its status
     */
    async start() {
      useSaved(readMainPc(dataDir, protect));
      if (!proxy) {
        proxy = await startTillProxy({
          getTarget: target,
          clientToken,
          version,
          onProblem: (problem) => monitor?.report(problem),
        });
      }
      return startMonitor();
    },

    /** The last status (null before the first check) */
    status: () => monitor?.last() ?? null,

    /** Ask the main PC now (the window's Retry) */
    retry: () => (monitor ? monitor.now() : Promise.resolve(null)),

    /** What Settings and the window show about the main PC */
    info() {
      const last = monitor?.last() ?? null;
      return {
        tillMode: Boolean(proxy),
        computerName: computerName(),
        mainPc: saved
          ? {
              address: saved.host ? addressText(saved) : null,
              fingerprint: formatFingerprint(saved.fingerprint),
              device: last?.device || saved.device || null,
              pharmacy: last?.pharmacy || saved.pharmacy || null,
              pairedAt: saved.pairedAt,
            }
          : null,
        status: last,
      };
    },

    /**
     * Pairs with a main PC (a code from its Settings > Other PCs) and saves
     * it. Doesn't start anything: main.js switches the window over.
     */
    async pair({ address, code, name }) {
      const paired = await pairWithMainPc({ address, code, name: String(name || '').trim() || computerName(), version });
      const pinned = new PinnedAgent(paired.fingerprint, { keepAlive: false });
      let pharmacy = null;
      try {
        pharmacy = (await check({ host: paired.host, port: paired.port, agent: pinned, token: paired.token, version })).pharmacy || null;
      } finally {
        pinned.destroy();
      }
      writeMainPc(dataDir, { ...paired, pharmacy }, protect);
      log(`Paired with the main PC at ${addressText(paired)} as "${paired.device.name}"`);
      if (proxy) {
        useSaved(readMainPc(dataDir, protect));
        await startMonitor();
      }
      return { device: paired.device, pharmacy, address: addressText(paired) };
    },

    /** This PC uses its own data again: forget the main PC and stop */
    async disconnect() {
      forgetMainPc(dataDir);
      log('Stopped using the main PC');
      await this.stop();
    },

    async stop() {
      monitor?.stop();
      monitor = null;
      const closing = proxy;
      proxy = null;
      useSaved(null);
      await closing?.close();
    },
  };
}
