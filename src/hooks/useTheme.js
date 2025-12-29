import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Theme Store
 * Manages dark/light mode state with persistence
 */

// Theme types
export const THEMES = {
  LIGHT: 'light',
  DARK: 'dark',
  SYSTEM: 'system',
};

// Get system preference
const getSystemTheme = () => {
  if (typeof window === 'undefined') return THEMES.LIGHT;
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? THEMES.DARK
    : THEMES.LIGHT;
};

// Apply theme to document
const applyTheme = (theme, systemTheme) => {
  const effectiveTheme = theme === THEMES.SYSTEM ? systemTheme : theme;
  const root = document.documentElement;

  if (effectiveTheme === THEMES.DARK) {
    root.classList.add('dark');
    root.style.colorScheme = 'dark';
  } else {
    root.classList.remove('dark');
    root.style.colorScheme = 'light';
  }

  return effectiveTheme;
};

// Create the store
export const useThemeStore = create(
  persist(
    (set, get) => ({
      theme: THEMES.LIGHT,
      systemTheme: getSystemTheme(),
      effectiveTheme: THEMES.LIGHT,

      // Set theme
      setTheme: (theme) => {
        const systemTheme = get().systemTheme;
        const effectiveTheme = applyTheme(theme, systemTheme);
        set({ theme, effectiveTheme });
      },

      // Toggle between light and dark
      toggleTheme: () => {
        const currentTheme = get().theme;
        const newTheme = currentTheme === THEMES.DARK ? THEMES.LIGHT : THEMES.DARK;
        const systemTheme = get().systemTheme;
        const effectiveTheme = applyTheme(newTheme, systemTheme);
        set({ theme: newTheme, effectiveTheme });
      },

      // Update system theme (called when system preference changes)
      updateSystemTheme: () => {
        const systemTheme = getSystemTheme();
        const theme = get().theme;
        const effectiveTheme = applyTheme(theme, systemTheme);
        set({ systemTheme, effectiveTheme });
      },

      // Initialize theme on app load
      initializeTheme: () => {
        const theme = get().theme;
        const systemTheme = getSystemTheme();
        const effectiveTheme = applyTheme(theme, systemTheme);
        set({ systemTheme, effectiveTheme });
      },
    }),
    {
      name: 'pharmacy-theme',
      partialize: (state) => ({ theme: state.theme }),
    }
  )
);

// Hook for easy access to theme functionality
export const useTheme = () => {
  const { theme, effectiveTheme, setTheme, toggleTheme, initializeTheme } = useThemeStore();

  return {
    theme,
    effectiveTheme,
    isDark: effectiveTheme === THEMES.DARK,
    setTheme,
    toggleTheme,
    initializeTheme,
    setLight: () => setTheme(THEMES.LIGHT),
    setDark: () => setTheme(THEMES.DARK),
    setSystem: () => setTheme(THEMES.SYSTEM),
  };
};

export default useTheme;
