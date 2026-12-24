import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { startInstallableApp } from './lib/app-install';
import { applyLook } from './lib/look';
import { endSplash } from './lib/splash';
import { applyTheme, followThemeAcrossTabs } from './lib/theme';

import './index.css';

// Apply the saved/system theme before first paint to avoid a light flash in dark mode.
applyTheme();
followThemeAcrossTabs();
startInstallableApp();

// The page is already readable in a system font; the web font takes over when it arrives (index.html).
const fontHref = document.getElementById("jassim-font")?.getAttribute("href");
if (fontHref) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: fontHref }));

void applyLook().then(() => createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
)).finally(endSplash);
