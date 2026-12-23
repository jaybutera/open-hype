import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { restorePaperAccounts } from './services/journal/accountSync.ts';

async function start() {
  // The app's stores read local storage as they load, so the restore comes first.
  if (import.meta.hot) await restorePaperAccounts();
  const { default: App } = await import('./App.tsx');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}

void start();
