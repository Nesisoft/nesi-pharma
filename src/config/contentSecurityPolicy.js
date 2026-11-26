/**
 * The Content Security Policy of the built app (vite.config.js puts it in
 * dist/index.html as a <meta>; `npm run dev` runs without it, since Vite's
 * development server needs inline scripts).
 *
 * The packaged app loads dist/index.html over file://. The policy lets the
 * page run only the app's own scripts (no inline scripts, no eval, nothing
 * from the internet), talk only to the local backend (127.0.0.1, any port:
 * the port is picked at each start) and the licence server, and never load
 * plugins. Styles may be inline (React and the toast library set them).
 * Images may come from https: (a pharmacy logo saved as a link).
 */
const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

export function buildContentSecurityPolicy({ licenceApiUrl } = {}) {
  const licence = originOf(licenceApiUrl);
  const directives = {
    'default-src': ["'self'", 'file:'],
    'script-src': ["'self'", 'file:'],
    'style-src': ["'self'", 'file:', "'unsafe-inline'"],
    'img-src': ["'self'", 'file:', 'data:', 'blob:', 'https:'],
    'font-src': ["'self'", 'file:', 'data:'],
    'connect-src': ["'self'", 'http://127.0.0.1:*', 'http://localhost:*', ...(licence ? [licence] : [])],
    'worker-src': ["'self'", 'blob:'],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

export default { buildContentSecurityPolicy };
