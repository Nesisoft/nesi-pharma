/**
 * Opening a path for the page (shell:openPath): folders only.
 *
 * shell.openPath opens a file with its program, so a page asking to "open" a
 * program or a script would run it. The app only ever opens folders (the
 * backup folders), so anything that isn't an existing folder is refused.
 * Pure apart from the two functions passed in (tested in
 * src/config/__tests__/openFolder.test.js).
 *
 * Resolves to '' when the folder was opened, else the reason (as
 * shell.openPath does).
 */
export async function openFolderOnly(target, { stat, openPath }) {
  if (typeof target !== 'string' || target.trim() === '') return 'No folder to open';
  let info;
  try {
    info = await stat(target);
  } catch {
    return 'That folder does not exist';
  }
  if (!info?.isDirectory?.()) return 'Only folders can be opened';
  return openPath(target);
}

export default { openFolderOnly };
