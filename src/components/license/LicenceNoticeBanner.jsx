import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Info, X } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { FEATURES_CHANGED_EVENT } from '@/config/features';
import {
  LICENCE_CHECKED_EVENT,
  dismissLicenceNotice,
  getCurrentLicense,
  getLicenceNotice,
  licenceWarnings,
  switchedOffMessage,
} from '@/services/license';

const CHECK_EVERY_MS = 30 * 60 * 1000;
const DISMISS_KEY = 'licence_banner_dismissed_on';
// The line other roles see, hidden separately (they share the PC)
const STAFF_DISMISS_KEY = 'licence_banner_staff_dismissed_on';

function today() {
  return new Date().toISOString().slice(0, 10);
}

function dismissedToday(key) {
  try {
    return localStorage.getItem(key) === today();
  } catch {
    return false;
  }
}

function dismissForToday(key) {
  try {
    localStorage.setItem(key, today());
  } catch {
    // ignore
  }
}

/**
 * A slim notice above every page (it never blocks work).
 *
 * For admins:
 * - once, which features were switched off because the plan doesn't
 *   include them, or by licence enforcement, or switched on again (until an
 *   admin clicks OK);
 * - what the licence check found (licenceWarnings): the countdown before
 *   features outside the free plan are switched off, that they were, a
 *   licence the server refused, or one this PC could not verify for 30 days.
 *   Hidden until tomorrow with the cross, except the countdown's last days.
 *
 * For everyone else, only while licence enforcement has the pharmacy on the
 * free plan: a neutral line pointing to the administrator.
 */
export function LicenceNoticeBanner() {
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [notice, setNotice] = useState(null);
  const [warning, setWarning] = useState(null);
  const [downgraded, setDowngraded] = useState(false);
  const [dismissed, setDismissed] = useState(() => dismissedToday(DISMISS_KEY));
  const [staffDismissed, setStaffDismissed] = useState(() => dismissedToday(STAFF_DISMISS_KEY));

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [latestNotice, licence] = await Promise.all([isAdmin ? getLicenceNotice() : null, getCurrentLicense()]);
        if (cancelled) return;
        setNotice(latestNotice);
        setWarning(isAdmin ? licenceWarnings(licence)[0] || null : null);
        // On the free plan: enforcement, or not confirmed for this PC
        setDowngraded(licence?.onFreePlan === true || licence?.downgraded === true);
      } catch {
        // A hint only; Settings > License shows the details
      }
    };
    load();
    const timer = setInterval(load, CHECK_EVERY_MS);
    window.addEventListener(LICENCE_CHECKED_EVENT, load);
    window.addEventListener(FEATURES_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(LICENCE_CHECKED_EVENT, load);
      window.removeEventListener(FEATURES_CHANGED_EVENT, load);
    };
  }, [isAdmin]);

  if (!isAdmin) {
    if (!downgraded || staffDismissed) return null;
    return (
      <div
        role="status"
        className="flex items-center gap-3 px-6 py-2 text-sm border-b bg-gray-50 border-gray-200 text-gray-800 dark:bg-gray-800/60 dark:border-gray-700 dark:text-gray-100"
      >
        <Info className="w-4 h-4 flex-shrink-0" />
        <p className="flex-1">Some features are switched off. Ask your administrator.</p>
        <button
          type="button"
          aria-label="Hide until tomorrow"
          className="p-1 rounded hover:bg-black/5"
          onClick={() => {
            dismissForToday(STAFF_DISMISS_KEY);
            setStaffDismissed(true);
          }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  }

  const acknowledge = async () => {
    const id = notice?.id;
    setNotice(null);
    try {
      await dismissLicenceNotice(id);
    } catch {
      // It shows again next time
    }
  };

  return (
    <>
      {notice && (
        <div
          role="status"
          className="flex items-center gap-3 px-6 py-2 text-sm border-b bg-blue-50 border-blue-200 text-blue-900 dark:bg-blue-900/30 dark:border-blue-800 dark:text-blue-100"
        >
          <Info className="w-4 h-4 flex-shrink-0" />
          <p className="flex-1">{switchedOffMessage(notice)}</p>
          {notice.source !== 'restored' && (
            <button type="button" className="font-medium underline whitespace-nowrap" onClick={() => navigate('/settings?tab=license')}>
              {/* A refused licence is not a plan question */}
              {notice.source === 'enforced' ? 'Open licence settings' : 'Compare plans'}
            </button>
          )}
          <button type="button" className="font-medium whitespace-nowrap px-2 py-0.5 rounded hover:bg-black/5" onClick={acknowledge}>
            OK
          </button>
        </div>
      )}
      {warning && (!dismissed || warning.dismissible === false) && (
        <div
          role="alert"
          className={`flex items-center gap-3 px-6 py-2 text-sm border-b ${
            warning.severity === 'error'
              ? 'bg-red-50 border-red-200 text-red-900 dark:bg-red-900/30 dark:border-red-800 dark:text-red-100'
              : 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-900/30 dark:border-amber-800 dark:text-amber-100'
          }`}
        >
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <p className="flex-1">{warning.message}</p>
          <button type="button" className="font-medium underline whitespace-nowrap" onClick={() => navigate('/settings?tab=license')}>
            Open licence settings
          </button>
          {warning.dismissible !== false && (
            <button
              type="button"
              aria-label="Hide until tomorrow"
              className="p-1 rounded hover:bg-black/5"
              onClick={() => {
                dismissForToday(DISMISS_KEY);
                setDismissed(true);
              }}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}
    </>
  );
}

export default LicenceNoticeBanner;
