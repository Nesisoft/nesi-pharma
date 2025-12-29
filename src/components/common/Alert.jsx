import React from 'react';
import { AlertCircle, CheckCircle, XCircle, X } from 'lucide-react';

export const Alert = ({ type = 'info', title, message, onClose }) => {
  const types = {
    info: {
      bg: 'bg-blue-50 dark:bg-blue-900/30',
      border: 'border-blue-200 dark:border-blue-800',
      icon: 'text-blue-600 dark:text-blue-400',
      title: 'text-blue-900 dark:text-blue-100',
      message: 'text-blue-700 dark:text-blue-300',
      Icon: AlertCircle,
    },
    success: {
      bg: 'bg-green-50 dark:bg-green-900/30',
      border: 'border-green-200 dark:border-green-800',
      icon: 'text-green-600 dark:text-green-400',
      title: 'text-green-900 dark:text-green-100',
      message: 'text-green-700 dark:text-green-300',
      Icon: CheckCircle,
    },
    warning: {
      bg: 'bg-orange-50 dark:bg-orange-900/30',
      border: 'border-orange-200 dark:border-orange-800',
      icon: 'text-orange-600 dark:text-orange-400',
      title: 'text-orange-900 dark:text-orange-100',
      message: 'text-orange-700 dark:text-orange-300',
      Icon: AlertCircle,
    },
    error: {
      bg: 'bg-red-50 dark:bg-red-900/30',
      border: 'border-red-200 dark:border-red-800',
      icon: 'text-red-600 dark:text-red-400',
      title: 'text-red-900 dark:text-red-100',
      message: 'text-red-700 dark:text-red-300',
      Icon: XCircle,
    },
  };
  
  const config = types[type];
  const Icon = config.Icon;
  
  return (
    <div className={`${config.bg} border ${config.border} rounded-lg p-4`}>
      <div className="flex items-start">
        <Icon className={`w-5 h-5 ${config.icon} mt-0.5`} />
        <div className="ml-3 flex-1">
          {title && <h3 className={`text-sm font-medium ${config.title}`}>{title}</h3>}
          <p className={`text-sm ${config.message} ${title ? 'mt-1' : ''}`}>{message}</p>
        </div>
        {onClose && (
          <button onClick={onClose} className={`ml-3 ${config.icon} hover:opacity-70`}>
            <X className="w-5 h-5" />
          </button>
        )}
      </div>
    </div>
  );
};