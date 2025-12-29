import React from 'react';
import { Sun, Moon, Monitor } from 'lucide-react';
import { useTheme, THEMES } from '@/hooks/useTheme';

export const ThemeToggle = ({ showLabel = false, size = 'md' }) => {
  const { theme, isDark, setTheme, toggleTheme } = useTheme();

  const sizeClasses = {
    sm: 'w-8 h-8',
    md: 'w-10 h-10',
    lg: 'w-12 h-12',
  };

  const iconSizes = {
    sm: 'w-4 h-4',
    md: 'w-5 h-5',
    lg: 'w-6 h-6',
  };

  return (
    <button
      onClick={toggleTheme}
      className={`${sizeClasses[size]} flex items-center justify-center rounded-lg transition-all duration-200
        ${isDark
          ? 'bg-slate-700 text-amber-400 hover:bg-slate-600'
          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-700 dark:text-amber-400 dark:hover:bg-slate-600'
        }`}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
    >
      {isDark ? (
        <Sun className={iconSizes[size]} />
      ) : (
        <Moon className={iconSizes[size]} />
      )}
    </button>
  );
};

export const ThemeSelector = ({ className = '' }) => {
  const { theme, setTheme } = useTheme();

  const options = [
    { value: THEMES.LIGHT, label: 'Light', icon: Sun },
    { value: THEMES.DARK, label: 'Dark', icon: Moon },
    { value: THEMES.SYSTEM, label: 'System', icon: Monitor },
  ];

  return (
    <div className={`flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-700 rounded-lg ${className}`}>
      {options.map((option) => {
        const Icon = option.icon;
        const isActive = theme === option.value;
        return (
          <button
            key={option.value}
            onClick={() => setTheme(option.value)}
            className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-all duration-200
              ${isActive
                ? 'bg-white dark:bg-slate-600 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
          >
            <Icon className="w-4 h-4" />
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
};

export default ThemeToggle;
