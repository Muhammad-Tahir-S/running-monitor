import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { cloudEnabled, sb } from './app/cloud';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';

// Start the auth client before the app renders, so it reads a sign-in link's token before anything else touches the URL.
if (cloudEnabled) sb();

// Draw the first screen in Geist, not a fallback that re-flows when Geist arrives. The fonts are preloaded, so this is
// normally a few milliseconds; a slow network gets the fallback after 800 ms rather than a blank page.
const fontsReady = (): Promise<unknown> =>
  'fonts' in document
    ? Promise.race([
        Promise.all([document.fonts.load('400 16px "Geist Variable"', 'a'), document.fonts.load('400 16px "Geist Mono Variable"', '1')]).catch(() => undefined),
        new Promise((r) => setTimeout(r, 800)),
      ])
    : Promise.resolve();

fontsReady().then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
