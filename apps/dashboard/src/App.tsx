import { Navigate, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { RequireAuth } from './lib/auth';
import { CompanyPage } from './pages/Company';
import { EventsPage } from './pages/Events';
import { JoinPage } from './pages/Join';
import { LoginPage } from './pages/Login';
import { OverviewPage } from './pages/Overview';
import { PairPage, ResumePairing } from './pages/Pair';
import { SitePage } from './pages/site/SitePage';
import { VersionsPage } from './pages/Versions';
import { SitesPage } from './pages/Sites';
import { UpdatePrompt } from './components/UpdatePrompt';

export function App() {
  return (
    <>
      <UpdatePrompt />
      <ResumePairing />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/join/:token" element={<JoinPage />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route index element={<OverviewPage />} />
          <Route path="/sites" element={<SitesPage />} />
          <Route path="/sites/:id" element={<SitePage />} />
          <Route path="/events" element={<EventsPage />} />
          <Route path="/versions" element={<VersionsPage />} />
          <Route path="/pair" element={<PairPage />} />
          <Route path="/pair/:code" element={<PairPage />} />
          <Route path="/company" element={<CompanyPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
