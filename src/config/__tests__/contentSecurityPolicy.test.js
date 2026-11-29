import { describe, it, expect } from 'vitest';
import { buildContentSecurityPolicy } from '../contentSecurityPolicy.js';

const directives = (policy) =>
  Object.fromEntries(policy.split('; ').map((part) => {
    const [name, ...sources] = part.split(' ');
    return [name, sources];
  }));

describe('the built app\'s Content Security Policy', () => {
  const policy = directives(buildContentSecurityPolicy({ licenceApiUrl: 'https://adurofie.nesisoft.com/api' }));

  it('runs only the app\'s own scripts: no inline scripts, no eval, nothing from the internet', () => {
    expect(policy['script-src']).toEqual(["'self'", 'file:']);
    expect(policy['object-src']).toEqual(["'none'"]);
    expect(policy['base-uri']).toEqual(["'none'"]);
  });

  it('talks only to the local backend (any port) and the licence server', () => {
    expect(policy['connect-src']).toEqual(["'self'", 'http://127.0.0.1:*', 'http://localhost:*', 'https://adurofie.nesisoft.com']);
  });

  it('leaves the licence server out when its address is not a URL', () => {
    expect(directives(buildContentSecurityPolicy({ licenceApiUrl: '' }))['connect-src']).not.toContain('');
    expect(directives(buildContentSecurityPolicy({}))['connect-src']).toHaveLength(3);
  });
});
