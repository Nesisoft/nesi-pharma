import React from 'react';
import { Lock, ArrowRight } from 'lucide-react';
import { Button } from './Button';
import { Card } from './Card';
import { useNavigate } from 'react-router-dom';
import { useUpgradeHint } from '@/hooks/useUpgradeHint';

/**
 * A whole page for a feature this pharmacy can't use: which plan includes it
 * (from the plans list, never typed in), or that it is switched off.
 *
 * feature: the feature key (FEATURE_MODULES in backend/src/constants/features.js)
 * featureName: the page's name, if it differs from the feature's
 */
export const FeatureUpgradePage = ({ feature, featureName, icon: Icon = Lock }) => {
  const navigate = useNavigate();
  const hint = useUpgradeHint(feature, { subject: featureName });
  const title = featureName || hint.featureName;

  return (
    <div className="flex items-center justify-center min-h-[70vh]">
      <Card className="max-w-2xl w-full">
        <div className="text-center py-12 px-6">
          {/* Icon */}
          <div className="mx-auto w-20 h-20 bg-amber-100 dark:bg-amber-900/30 rounded-full flex items-center justify-center mb-6">
            <Icon className="w-10 h-10 text-amber-600 dark:text-amber-400" />
          </div>

          {/* Title */}
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-3">
            {title} Not Available
          </h2>

          {/* Which plan includes it, or that it is switched off (once the
              pharmacy's plan has been read) */}
          {!hint.pending && (
            <>
              <p className="text-slate-600 dark:text-slate-300 mb-2 max-w-md mx-auto">{hint.message}</p>
              {hint.note && <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">{hint.note}</p>}
            </>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3 justify-center mt-6">
            <Button variant="outline" onClick={() => navigate('/dashboard')}>
              Go to Dashboard
            </Button>
            {!hint.pending && hint.action && (
              <Button variant="primary" icon={ArrowRight} onClick={() => navigate(hint.action.to)}>
                {hint.action.label}
              </Button>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
};
