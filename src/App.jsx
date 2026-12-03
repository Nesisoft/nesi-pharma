import React, { useEffect, useState } from 'react';
import { RouterProvider } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider } from './hooks/useAuth';
import { FeaturesProvider } from './hooks/useFeatures';
import { DataAccessProvider } from './hooks/useDataAccess';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HelpButton } from './components/UserGuide';
import { router } from './router';
import { useThemeStore } from './hooks/useTheme';
import { getSetupStatus, SETUP_STATUS } from './services/setup';
import { Setup } from './pages/Setup';
import MainPcGate from './components/network/MainPcGate';
import { Loader2, AlertCircle, RefreshCw } from 'lucide-react';
import appIcon from '/icon.png';

// Loading screen component
function LoadingScreen() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-slate-100 flex items-center justify-center">
      <div className="text-center">
        <div className="w-16 h-16 bg-blue-600 rounded-xl flex items-center justify-center overflow-hidden mx-auto mb-4">
          <img src={appIcon} alt="Adurofie PMS" className="w-12 h-12 object-contain" />
        </div>
        <div className="flex items-center justify-center space-x-2">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          <span className="text-slate-600">Loading...</span>
        </div>
      </div>
    </div>
  );
}

// Error screen component
function ErrorScreen({ message, onRetry }) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-slate-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl p-8 max-w-md text-center">
        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <AlertCircle className="w-8 h-8 text-red-600" />
        </div>
        <h2 className="text-xl font-semibold text-slate-900 mb-2">Connection Error</h2>
        <p className="text-slate-600 mb-6">{message}</p>
        <button
          onClick={onRetry}
          className="inline-flex items-center px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          Retry
        </button>
      </div>
    </div>
  );
}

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

// Setup check wrapper - checks if system needs initial setup
function SetupCheckWrapper({ children }) {
  const [setupStatus, setSetupStatus] = useState(null); // null = loading, 'error', 'UNINITIALIZED', 'READY'
  const [errorMessage, setErrorMessage] = useState('');

  // The backend couldn't say whether this PC is set up
  const showSetupError = (error) => {
    console.error('Failed to check setup status:', error);
    setSetupStatus('error');
    setErrorMessage(
      error.message?.includes('fetch') || error.message?.includes('network')
        ? 'Unable to connect to the server. Please ensure the backend is running.'
        : error.message || 'Failed to check system status'
    );
  };

  // Ask again (Try Again, after setup): the loading screen first
  const checkSetupStatus = () => {
    setSetupStatus(null);
    setErrorMessage('');
    return getSetupStatus().then((status) => setSetupStatus(status.status), showSetupError);
  };

  // The first time (the state starts as loading): state changes only once it answers
  useEffect(() => {
    let current = true;
    getSetupStatus().then(
      (status) => {
        if (current) setSetupStatus(status.status);
      },
      (error) => {
        if (current) showSetupError(error);
      }
    );
    return () => {
      current = false;
    };
  }, []);

  const handleSetupComplete = () => {
    // Clear any stale auth tokens from previous installations
    localStorage.removeItem('auth_token');
    // After setup, recheck status which should now be READY
    checkSetupStatus();
  };

  // Loading state
  if (setupStatus === null) {
    return <LoadingScreen />;
  }

  // Error state
  if (setupStatus === 'error') {
    return <ErrorScreen message={errorMessage} onRetry={checkSetupStatus} />;
  }

  // System needs setup - clear any stale auth tokens
  if (setupStatus === SETUP_STATUS.UNINITIALIZED) {
    // Clear stale tokens from previous installations
    localStorage.removeItem('auth_token');
    return (
      <>
        <Setup onSetupComplete={handleSetupComplete} />
        <Toaster position="top-right" />
      </>
    );
  }

  // System is ready - render normal app
  return children;
}

function App() {
  return (
    <ErrorBoundary>
      {/* A PC using the main PC's data: nothing opens without it (LAN part 3) */}
      <MainPcGate>
        <SetupCheckWrapper>
          <AuthProvider>
            <DataAccessProvider>
              <FeaturesProvider>
                <AppContent />
              </FeaturesProvider>
            </DataAccessProvider>
          </AuthProvider>
        </SetupCheckWrapper>
      </MainPcGate>
    </ErrorBoundary>
  );
}

export default App;