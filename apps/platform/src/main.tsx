import React from 'react';
import { createRoot } from 'react-dom/client';
// The owner app's design system: tokens, layout, buttons, tables, forms and the account menu.
import '../../web/src/styles.css';
import '../../web/src/auth/auth.css';
import './admin.css';
import { App } from './App';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Root element #root was not found.');
createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
