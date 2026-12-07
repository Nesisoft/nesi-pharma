import { describe, it, expect } from 'vitest';
import { cloudServerUrl, PACKAGED_CLOUD_URL } from '../../../electron/cloudServer.js';

describe('The cloud address the desktop app gives its backend', () => {
  it('is none in an installed app until the cloud is hosted, whatever the PC\'s environment says', () => {
    expect(PACKAGED_CLOUD_URL).toBeNull();
    expect(cloudServerUrl({ isPackaged: true, env: { ADUROFIE_CLOUD_URL: 'http://evil.example' } })).toBeNull();
  });

  it('can point a development run at a local cloud server', () => {
    expect(cloudServerUrl({ isPackaged: false, env: { ADUROFIE_CLOUD_URL: 'http://127.0.0.1:3002' } })).toBe('http://127.0.0.1:3002');
    expect(cloudServerUrl({ isPackaged: false, env: {} })).toBeNull();
  });
});
