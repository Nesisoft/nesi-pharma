/**
 * The public keys this app trusts for signed licences (services/licenceToken.js),
 * by key id: base64 SPKI DER of Ed25519 keys. The admin platform signs with the
 * private key (Render: LICENSE_SIGNING_KEY; made by `npm run licence:keygen` in
 * nesi-pharma-admin/server, kept in %USERPROFILE%\.adurofie\licence-signing-key.pem).
 *
 * Never remove a key while installed apps may hold licences signed with it. To
 * move to a new key: add it here, release, then switch the server to it.
 */
export const LICENCE_PUBLIC_KEYS = Object.freeze({
  '6d83f787bbc4362c': 'MCowBQYDK2VwAyEAibuJpcJ3BDEbcOr20cjDnM0d5X66JSKy/T4dtKnpcOw=',
});
