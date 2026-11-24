/**
 * Preload for backends spawned by tests (backendProcess.js: node --import):
 * trust the test process's licence signing key (licenceSigning.js). Test
 * files are never packaged, so installed apps can't load this.
 */
import { trustLicencePublicKeysForTests } from '../src/services/licenceToken.js';

const kid = process.env.ADUROFIE_TEST_LICENCE_KID;
const key = process.env.ADUROFIE_TEST_LICENCE_PUBLIC_KEY;
if (kid && key) trustLicencePublicKeysForTests({ [kid]: key });
