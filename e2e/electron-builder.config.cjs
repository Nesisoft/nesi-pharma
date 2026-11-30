// The real-app test's build (CI): the release settings in package.json
// "build" - fuses, files, the bundled backend and Node - without the afterPack
// check (scripts/verify-package.js). That check signs a test licence with the
// licence signing key, which stays on the release PC and never goes to CI.
// Releases still build with package.json and run the check.
//   npx electron-builder --win --dir --publish never --config e2e/electron-builder.config.cjs
const { build } = require('../package.json');

const { afterPack: _releaseCheck, ...settings } = build;

module.exports = settings;
