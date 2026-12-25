import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AuthGate } from './auth/AuthGate';
import { AuthProvider } from './auth/AuthContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Root element #root was not found.');
createRoot(rootElement, {
  // A caught render error is logged by kind only: its message and stack can carry record data.
  onCaughtError: (error) =>
    console.error('Nook: a screen failed to render.', error instanceof Error ? error.name : ''),
}).render(
  <React.StrictMode>
    {/* Last resort, for a failure outside the screen area (the shell or sign-in). */}
    <ErrorBoundary>
      <AuthProvider>
        <AuthGate>
          <App />
        </AuthGate>
      </AuthProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
