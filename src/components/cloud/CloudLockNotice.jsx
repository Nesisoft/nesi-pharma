import React from 'react';
import { Alert } from '@/components/common';

/**
 * Why this screen's changes are locked on a PC that joined the cloud
 * (hooks/useCloudLock.js): nothing when they aren't
 */
export function CloudLockNotice({ lock }) {
  if (!lock?.locked) return null;
  return <Alert type="warning" title="Saved on the cloud first" message={lock.message} />;
}

export default CloudLockNotice;
