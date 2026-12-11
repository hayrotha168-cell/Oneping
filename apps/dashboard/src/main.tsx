import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { ApiError } from './lib/api';
import { ME_KEY } from './lib/auth';
import { lockZoomInInstalledApp, registerServiceWorker } from './components/InstallApp';
import { useLang } from './lib/i18n';
import './index.css';

registerServiceWorker();
lockZoomInInstalledApp();

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    // Session expired mid-use: drop the cached user so RequireAuth sends us to /login.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) queryClient.setQueryData(ME_KEY, null);
    },
  }),
  defaultOptions: {
    queries: {
      retry: (count, err) =>
        !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
    mutations: {
      onError: (err) => {
        if (err instanceof ApiError && err.status === 401) queryClient.setQueryData(ME_KEY, null);
      },
    },
  },
});

/** Re-mounts the app when the language changes, so every text is drawn again (data stays cached). */
function Root() {
  const lang = useLang();
  return <App key={lang} />;
}

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
