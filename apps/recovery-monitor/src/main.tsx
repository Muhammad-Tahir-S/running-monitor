import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { cloudEnabled, sb } from './app/cloud';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';

// Start the auth client before the app renders, so it reads a sign-in link's token before anything else touches the URL.
if (cloudEnabled) sb();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
