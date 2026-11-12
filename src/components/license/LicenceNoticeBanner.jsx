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

function today() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * A slim notice above every page, for admins only (it never blocks work):
 * - once, which features were switched off because the plan doesn't
 *   include them (until an admin clicks OK);
 * - what the licence check found: a licence the licence server says is
 *   revoked, suspended or expired, or one this PC could not verify for 30
 *   days (hidden until tomorrow with the cross).
 */
export function LicenceNoticeBanner() {
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [notice, setNotice] = useState(null);
  const [warning, setWarning] = useState(null);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === today();
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const [latestNotice, licence] = await Promise.all([getLicenceNotice(), getCurrentLicense()]);
        if (cancelled) return;
        setNotice(latestNotice);
        setWarning(licenceWarnings(licence)[0] || null);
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

  if (!isAdmin) return null;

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
          <button type="button" className="font-medium underline whitespace-nowrap" onClick={() => navigate('/settings?tab=license')}>
            Compare plans
          </button>
          <button type="button" className="font-medium whitespace-nowrap px-2 py-0.5 rounded hover:bg-black/5" onClick={acknowledge}>
            OK
          </button>
        </div>
      )}
      {warning && !dismissed && (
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
          <button
            type="button"
            aria-label="Hide until tomorrow"
            className="p-1 rounded hover:bg-black/5"
            onClick={() => {
              try {
                localStorage.setItem(DISMISS_KEY, today());
              } catch {
                // ignore
              }
              setDismissed(true);
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </>
  );
}

export default LicenceNoticeBanner;
