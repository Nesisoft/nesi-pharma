import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';

// Shown when a signed-in user opens a page their role doesn't include
export const AccessDenied = () => {
  const navigate = useNavigate();
  return (
    <div className="flex items-center justify-center py-24">
      <div className="text-center max-w-md">
        <div className="w-14 h-14 bg-amber-100 dark:bg-amber-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
          <ShieldAlert className="w-7 h-7 text-amber-600 dark:text-amber-400" />
        </div>
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white mb-2">No access to this page</h2>
        <p className="text-slate-600 dark:text-slate-400 mb-6">
          Your role doesn't include this part of Adurofie PMS. Ask an administrator if you need access.
        </p>
        <button
          onClick={() => navigate('/')}
          className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
        >
          Go to Dashboard
        </button>
      </div>
    </div>
  );
};
