import React from 'react';
import { ChevronDown, AlertCircle } from 'lucide-react';

export const Select = ({ 
  label, 
  options, 
  value, 
  onChange, 
  placeholder, 
  error, 
  fullWidth = true,
  name,
  required 
}) => {
  return (
    <div className={`${fullWidth ? 'w-full' : ''}`}>
      {label && (
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
          {label} {required && <span className="text-red-500">*</span>}
        </label>
      )}
      <div className="relative">
        <select
          name={name}
          value={value}
          onChange={onChange}
          required={required}
          className={`
            w-full px-4 py-2.5 border rounded-lg appearance-none
            ${error ? 'border-red-500 focus:ring-red-500' : 'border-slate-300 dark:border-slate-600 focus:ring-blue-500'}
            focus:outline-none focus:ring-2 focus:border-transparent
            bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 cursor-pointer
            transition-all duration-200
          `}
        >
          {placeholder && <option value="">{placeholder}</option>}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown className="absolute right-3 top-1/2 transform -translate-y-1/2 w-5 h-5 text-slate-400 dark:text-slate-500 pointer-events-none" />
      </div>
      {error && (
        <p className="mt-1.5 text-sm text-red-600 dark:text-red-400 flex items-center">
          <AlertCircle className="w-4 h-4 mr-1" />
          {error}
        </p>
      )}
    </div>
  );
};