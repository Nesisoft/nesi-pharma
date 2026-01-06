import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/globals.css';
import { initSentry } from './utils/sentry';
import { initializeDatabase } from './services/database/db';

// Initialize Sentry error tracking
initSentry();

// Initialize database before rendering the app
// This ensures all required tables exist
initializeDatabase()
  .then(() => {
    console.log('Database ready');
  })
  .catch((error) => {
    console.error('Database initialization error:', error);
    // Show a user-friendly error message
    const root = document.getElementById('root');
    if (root) {
      root.innerHTML = `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; font-family: sans-serif; padding: 20px; text-align: center;">
          <h1 style="color: #dc2626; margin-bottom: 16px;">Database Error</h1>
          <p style="color: #64748b; margin-bottom: 24px;">
            There was a problem initializing the database. Please try refreshing the page.
            If the problem persists, you may need to clear your browser data for this site.
          </p>
          <button onclick="location.reload()" style="background: #2563eb; color: white; padding: 12px 24px; border: none; border-radius: 8px; cursor: pointer; font-size: 16px;">
            Refresh Page
          </button>
        </div>
      `;
    }
  });

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);