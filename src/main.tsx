import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/tokens.css';

if (typeof document !== 'undefined' && !document.querySelector('link[rel="icon"]')) {
  const iconLink = document.createElement('link');
  iconLink.rel = 'icon';
  iconLink.type = 'image/svg+xml';
  iconLink.href =
    'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22%3E%3Crect width=%2232%22 height=%2232%22 rx=%226%22 fill=%22%231d4ed8%22/%3E%3Ctext x=%2216%22 y=%2221%22 text-anchor=%22middle%22 font-family=%22sans-serif%22 font-size=%2213%22 font-weight=%22700%22 fill=%22%23fff%22%3EWN%3C/text%3E%3C/svg%3E';
  document.head.appendChild(iconLink);
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Failed to mount WF-2 application: #root element not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
