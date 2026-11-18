import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import process from 'process';

// Plans are data in the admin platform (Tier Configs): which plan includes a
// feature comes from the plans list (planForFeature in src/services/plans.js,
// shown through useUpgradeHint / FeatureLockedHint / FeatureUpgradePage).
// A plan name typed into a page goes wrong as soon as the plans change, as
// "Upgrade to Standard or Higher" did for paying Standard pharmacies.

// Vitest runs from the repository root (vitest.config.js)
const SCANNED = ['src/pages', 'src/components', 'src/hooks'];
// Legal texts: worded by the owner, not generated from the plans (in 1.2.0
// they still name the four tiers and a cloud backup that doesn't exist)
const LEGAL_PAGES = ['src/pages/TermsOfService.jsx', 'src/pages/PrivacyPolicy.jsx'];

// "Standard plan", "Professional tier", "Standard+", "Standard or Higher",
// "Basic (free) tier", "Enterprise plans"... (capitalised: a plan's name)
const PLAN_NAME = /\b(Basic|Standard|Professional|Enterprise)\b\s*(\(free\)\s*)?([Pp]lans?\b|[Tt]iers?\b|\+|[Oo]r [Hh]igher)/;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return /\.(js|jsx)$/.test(entry.name) ? [full] : [];
  });
}

const relative = (file) => path.relative(process.cwd(), file).split(path.sep).join('/');

describe('Plan names in the app', () => {
  it('are never typed into pages, components or hooks (comments included)', () => {
    const found = SCANNED.flatMap((dir) => sourceFiles(path.resolve(dir)))
      .filter((file) => !LEGAL_PAGES.includes(relative(file)))
      .flatMap((file) =>
        fs
          .readFileSync(file, 'utf8')
          .split(/\r?\n/)
          .map((line, index) => ({ line: line.trim(), at: `${relative(file)}:${index + 1}` }))
          .filter(({ line }) => PLAN_NAME.test(line))
          .map(({ line, at }) => `${at}  ${line}`)
      );

    expect(found).toEqual([]);
  });

  it('finds the kinds of text it is meant to find', () => {
    for (const text of [
      'Upgrade to Standard or Higher',
      'Barcode scanning requires Standard plan or higher',
      'Refunds require Standard tier or higher',
      'available in Standard, Professional, and Enterprise plans',
      '<Badge>Standard+</Badge>',
      'Your account will revert to the Basic (free) tier',
    ]) {
      expect(PLAN_NAME.test(text), text).toBe(true);
    }
    // A feature, a permission or a legacy tier value is not a plan name
    for (const text of ['View Basic Reports', 'canBasic', "tier === 'professional'", 'Professional mode can only be set for professional tier']) {
      expect(PLAN_NAME.test(text), text).toBe(false);
    }
  });
});
