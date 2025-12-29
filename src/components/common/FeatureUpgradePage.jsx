import React from 'react';
import { Lock, ArrowRight, Check } from 'lucide-react';
import { Button, Card } from '@/components/common';
import { useNavigate } from 'react-router-dom';

export const FeatureUpgradePage = ({ featureName, icon: Icon = Lock }) => {
  const navigate = useNavigate();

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
            {featureName} Not Available
          </h2>

          {/* Description */}
          <p className="text-slate-600 dark:text-slate-300 mb-6 max-w-md mx-auto">
            This feature is available in Standard, Professional, and Enterprise plans.
            Upgrade your plan to unlock this and many other powerful features.
          </p>

          {/* Feature Benefits */}
          <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-6 mb-8 text-left max-w-md mx-auto">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
              Included in paid plans:
            </h3>
            <ul className="space-y-3">
              <li className="flex items-start gap-3">
                <Check className="w-5 h-5 text-green-600 dark:text-green-400 flex-shrink-0 mt-0.5" />
                <span className="text-sm text-slate-600 dark:text-slate-300">
                  {featureName} and full analytics
                </span>
              </li>
              <li className="flex items-start gap-3">
                <Check className="w-5 h-5 text-green-600 dark:text-green-400 flex-shrink-0 mt-0.5" />
                <span className="text-sm text-slate-600 dark:text-slate-300">
                  Barcode scanning for faster checkouts
                </span>
              </li>
              <li className="flex items-start gap-3">
                <Check className="w-5 h-5 text-green-600 dark:text-green-400 flex-shrink-0 mt-0.5" />
                <span className="text-sm text-slate-600 dark:text-slate-300">
                  Multi-user support and advanced reporting
                </span>
              </li>
              <li className="flex items-start gap-3">
                <Check className="w-5 h-5 text-green-600 dark:text-green-400 flex-shrink-0 mt-0.5" />
                <span className="text-sm text-slate-600 dark:text-slate-300">
                  Customer management and prescriptions
                </span>
              </li>
            </ul>
          </div>

          {/* Action Buttons */}
          <div className="flex gap-3 justify-center">
            <Button
              variant="outline"
              onClick={() => navigate('/dashboard')}
            >
              Go to Dashboard
            </Button>
            <Button
              variant="primary"
              icon={ArrowRight}
              onClick={() => navigate('/settings')}
            >
              View Plans & Upgrade
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
};
