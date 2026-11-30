import { describe, it, expect } from 'vitest';
import { allowPermission, isAppPage } from '../../../electron/permissions.js';

// What the app's pages may ask the PC for (electron/permissions.js, wired in
// electron/main.js): the camera for prescription photos, and the clipboard
const installed = { pageUrl: 'file:///C:/Program%20Files/Adurofie%20PMS/resources/app.asar/dist/index.html#/prescriptions' };
const dev = { pageUrl: 'http://localhost:5173/#/prescriptions', devServerOrigin: 'http://localhost:5173' };

describe('permissions of the app\'s pages', () => {
  it('allows the camera, video only, for the app\'s own page', () => {
    expect(allowPermission('media', { mediaTypes: ['video'] }, installed)).toBe(true);
    expect(allowPermission('media', { mediaTypes: ['video'] }, dev)).toBe(true);
    // Never the microphone
    expect(allowPermission('media', { mediaTypes: ['audio'] }, installed)).toBe(false);
    expect(allowPermission('media', { mediaTypes: ['video', 'audio'] }, installed)).toBe(false);
    expect(allowPermission('media', {}, installed)).toBe(false);
  });

  it('allows copying to the clipboard (the recovery key, a temporary password)', () => {
    expect(allowPermission('clipboard-sanitized-write', {}, installed)).toBe(true);
  });

  it('refuses everything else', () => {
    for (const permission of ['geolocation', 'notifications', 'midi', 'midiSysex', 'display-capture', 'openExternal', 'pointerLock', 'fullscreen', 'unknown']) {
      expect(allowPermission(permission, {}, installed)).toBe(false);
    }
  });

  it('refuses pages that aren\'t the app\'s', () => {
    expect(allowPermission('media', { mediaTypes: ['video'], requestingUrl: 'https://example.com/' }, installed)).toBe(false);
    expect(allowPermission('media', { mediaTypes: ['video'] }, { pageUrl: 'https://example.com/' })).toBe(false);
    // The dev server counts only in development
    expect(allowPermission('media', { mediaTypes: ['video'] }, { pageUrl: 'http://localhost:5173/' })).toBe(false);
    expect(isAppPage('not a url')).toBe(false);
    expect(isAppPage('http://localhost:5174/', { devServerOrigin: 'http://localhost:5173' })).toBe(false);
  });
});
