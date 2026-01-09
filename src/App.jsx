import React, { useEffect } from 'react';
import { RouterProvider } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider } from './hooks/useAuth';
import { FeaturesProvider } from './hooks/useFeatures';
import { DataAccessProvider } from './hooks/useDataAccess';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HelpButton } from './components/UserGuide';
import { router } from './router';
import { useThemeStore } from './hooks/useTheme';

function AppContent() {
  const { initializeTheme, updateSystemTheme, effectiveTheme } = useThemeStore();

  useEffect(() => {
    // Initialize theme
    initializeTheme();

    // Listen for system theme changes
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => updateSystemTheme();
    mediaQuery.addEventListener('change', handleChange);

    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [initializeTheme, updateSystemTheme]);

  return (
    <>
      <RouterProvider router={router} />
      <HelpButton />
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3000,
          style: {
            background: effectiveTheme === 'dark' ? '#1e293b' : '#363636',
            color: '#fff',
          },
          success: {
            duration: 3000,
            iconTheme: {
              primary: '#10b981',
              secondary: '#fff',
            },
          },
          error: {
            duration: 4000,
            iconTheme: {
              primary: '#ef4444',
              secondary: '#fff',
            },
          },
        }}
      />
    </>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <DataAccessProvider>
          <FeaturesProvider>
            <AppContent />
          </FeaturesProvider>
        </DataAccessProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;