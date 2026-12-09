/**
 * A PC's link to the cloud, kept in its data folder as cloud-link.json
 * (roadmap section 8, phase 3 step 2; services/cloudLink.js writes it):
 * outside pharmacy.db like the device id and the session secret, so a backup
 * carries no device token and a restore doesn't undo the link.
 *
 * A PC that has joined (or is joining) records every change for the cloud,
 * whatever its data says: a backup restored from before it joined has
 * recording off, and the app's start and a restore turn it back on
 * (recordsForCloud).
 *
 * A new branch's PC that has its device token but not yet the data it starts
 * from (the first-run wizard, services/branchPcSetup.js) keeps the token in
 * branch-join.json instead, until the copy is saved: cloud-link.json is
 * written only then, so nothing syncs before.
 *
 * No import of config/database.js: that module reads this at the start.
 */
import fs from 'fs';
import path from 'path';

export const CLOUD_LINK_FILE = 'cloud-link.json';
export const BRANCH_JOIN_FILE = 'branch-join.json';

/** The link kept in `folder`, or null (none, or not readable) */
export function readCloudLinkIn(folder) {
  if (!folder) return null;
  try {
    const link = JSON.parse(fs.readFileSync(path.join(folder, CLOUD_LINK_FILE), 'utf8'));
    return link?.state === 'joining' || link?.state === 'joined' ? link : null;
  } catch {
    return null;
  }
}

// Written whole, then renamed into place
function writeJsonIn(folder, name, value) {
  const file = path.join(folder, name);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

/** Save the link */
export function writeCloudLinkIn(folder, link) {
  writeJsonIn(folder, CLOUD_LINK_FILE, link);
}

export function clearCloudLinkIn(folder) {
  if (folder) fs.rmSync(path.join(folder, CLOUD_LINK_FILE), { force: true });
}

/** A branch's PC that joined but has no data yet: its join, or null */
export function readBranchJoinIn(folder) {
  if (!folder) return null;
  try {
    const join = JSON.parse(fs.readFileSync(path.join(folder, BRANCH_JOIN_FILE), 'utf8'));
    return join?.token && join?.cloudUrl ? join : null;
  } catch {
    return null;
  }
}

export function writeBranchJoinIn(folder, join) {
  writeJsonIn(folder, BRANCH_JOIN_FILE, join);
}

export function clearBranchJoinIn(folder) {
  if (folder) fs.rmSync(path.join(folder, BRANCH_JOIN_FILE), { force: true });
}

/** Does the PC whose data folder this is record changes for the cloud? */
export function recordsForCloud(folder) {
  return readCloudLinkIn(folder) !== null;
}
