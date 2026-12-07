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
 * No import of config/database.js: that module reads this at the start.
 */
import fs from 'fs';
import path from 'path';

export const CLOUD_LINK_FILE = 'cloud-link.json';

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

/** Save the link (written whole, then renamed into place) */
export function writeCloudLinkIn(folder, link) {
  const file = path.join(folder, CLOUD_LINK_FILE);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(link, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

export function clearCloudLinkIn(folder) {
  if (folder) fs.rmSync(path.join(folder, CLOUD_LINK_FILE), { force: true });
}

/** Does the PC whose data folder this is record changes for the cloud? */
export function recordsForCloud(folder) {
  return readCloudLinkIn(folder) !== null;
}
