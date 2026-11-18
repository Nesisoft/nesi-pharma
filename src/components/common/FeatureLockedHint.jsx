import React from 'react';
import { Link } from 'react-router-dom';
import { useUpgradeHint } from '@/hooks/useUpgradeHint';

const DEFAULT_MESSAGE_CLASS = 'text-sm text-slate-600 dark:text-slate-300 mb-4';
const DEFAULT_LINK_CLASS =
  'inline-flex items-center px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-colors';

/**
 * The message for a locked feature, inside a page's own locked card: the plan
 * that includes it (from the plans list, never typed in), or that it is
 * switched off in Settings > Features, then a link to the right Settings tab
 * for users who may open it, or what to ask the administrator. Nothing is
 * shown while the pharmacy's plan is still being read, so a user never reads
 * a provisional message.
 *
 * feature: the feature key (FEATURE_MODULES in backend/src/constants/features.js)
 * subject: what the card is about, if it isn't the feature itself
 */
export function FeatureLockedHint({
  feature,
  subject,
  messageClassName = DEFAULT_MESSAGE_CLASS,
  linkClassName = DEFAULT_LINK_CLASS,
}) {
  const hint = useUpgradeHint(feature, { subject });
  if (hint.pending) return null;
  return (
    <>
      <p className={messageClassName}>{hint.note ? `${hint.message} ${hint.note}` : hint.message}</p>
      {hint.action && (
        <Link to={hint.action.to} className={linkClassName}>
          {hint.action.label}
        </Link>
      )}
    </>
  );
}

export default FeatureLockedHint;
