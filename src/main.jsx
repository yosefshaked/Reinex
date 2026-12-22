import React from 'react';
import ReactDOM from 'react-dom/client';
import { DirectionProvider } from '@radix-ui/react-direction';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
// The app font, bundled with the app (no request to an outside font server): the weights in use, 400-700.
import '@fontsource/assistant/400.css';
import '@fontsource/assistant/500.css';
import '@fontsource/assistant/600.css';
import '@fontsource/assistant/700.css';
// The accessibility "readable font" mode (Arimo: Arial's open twin, Hebrew and Latin). The browser downloads it only when the mode is on.
import '@fontsource/arimo/400.css';
import '@fontsource/arimo/500.css';
import '@fontsource/arimo/600.css';
import '@fontsource/arimo/700.css';
import './index.css';
import { installNumberInputWheelGuard } from './lib/number-input-wheel-guard.js';
import AppShell from './components/layout/AppShell.jsx';
import CalendarPage from './features/calendar/pages/CalendarPage.jsx';
import TemplateManagerPage from './features/calendar/pages/TemplateManagerPage.jsx';
import EmployeesPage from './pages/EmployeesPage.jsx';
import ServicesPage from './pages/ServicesPage.jsx';
import ServiceProfilePage from './pages/ServiceProfilePage.jsx';
import FinancialsPage from './pages/FinancialsPage.jsx';
import StudentsPage from './features/students/pages/StudentsPage.jsx';
import StudentDetailPage from './features/students/pages/StudentDetailPage.jsx';
import WaitingListPage from './features/waiting-list/pages/WaitingListPage.jsx';
import OneTimeCustomersPage from './features/clients/pages/OneTimeCustomersPage.jsx';
import Settings from './pages/Settings.jsx';
import { RuntimeConfigProvider } from './runtime/RuntimeConfigContext.jsx';
import { SupabaseProvider } from './context/SupabaseContext.jsx';
import { isAuthClientInitialized } from './lib/supabase-manager.js';
import Diagnostics from './runtime/Diagnostics.jsx';
import Login from './pages/Login.jsx';
import ForgotPassword from './pages/ForgotPassword.jsx';
import UpdatePassword from './pages/UpdatePassword.jsx';
import VerifyEmail from './pages/VerifyEmail.jsx';
import CompleteRegistrationPage from './components/pages/CompleteRegistrationPage.jsx';
import AcceptInvitePage from './components/pages/AcceptInvitePage.jsx';
import { AuthProvider } from './auth/AuthContext.jsx';
import AuthGuard from './auth/AuthGuard.jsx';
import { AccountProvider } from './account/AccountContext.jsx';
import { OrgProvider } from './org/OrgContext.jsx';
import OrgSelection from './pages/OrgSelection.jsx';
import AccountSetupPage from './pages/AccountSetupPage.jsx';
import AccountPage from './pages/AccountPage.jsx';
import AccountReactivationPage from './pages/AccountReactivationPage.jsx';
import LandingPage from './pages/LandingPage.jsx';
import PendingReportsPage from './features/sessions/pages/PendingReportsPage.jsx';
import FormsListPage from './features/forms/pages/FormsListPage.jsx';
import FormBuilderPage from './features/forms/pages/FormBuilderPage.jsx';
import FormPreviewPage from './features/forms/pages/FormPreviewPage.jsx';
import FormBlocksPage from './features/forms/pages/FormBlocksPage.jsx';
import ImportWorkspacesListPage from './features/import-workspaces/pages/ImportWorkspacesListPage.jsx';
import ImportWorkspaceDashboard from './features/import-workspaces/pages/ImportWorkspaceDashboard.jsx';
import SubmitFormPage from './pages/SubmitFormPage.jsx';
import LegalPage from './pages/LegalPage.jsx';
import { bootstrapSupabaseCallback } from './auth/bootstrapSupabaseCallback.js';
import AdminApp from './admin/AdminApp.jsx';
import { initPostHog } from './lib/analytics/posthog.js';

bootstrapSupabaseCallback();
initPostHog();

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  // Intentionally avoid console logging here to prevent accidental data leaks.
  componentDidCatch() {}

  render() {
    // Keep UX minimal; this boundary exists primarily for logging.
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

function App({ config = null }) {
  return (
    <DirectionProvider dir="rtl">
      <RuntimeConfigProvider config={config}>
      <SupabaseProvider>
        <AuthProvider>
          <AccountProvider>
          <OrgProvider>
            <HashRouter>
              <Routes>
                <Route path="/" element={<LandingPage />} />
                <Route path="/login" element={<Login />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/update-password" element={<UpdatePassword />} />
                <Route path="/verify-email" element={<VerifyEmail />} />
                <Route path="/complete-registration" element={<CompleteRegistrationPage />} />
                <Route path="/accept-invite" element={<AcceptInvitePage />} />
                <Route path="/submit" element={<SubmitFormPage />} />
                <Route path="/legal" element={<LegalPage />} />
                <Route path="/legal/:slug" element={<LegalPage />} />
                <Route element={<AuthGuard />}>
                  <Route path="/account/setup" element={<AccountSetupPage />} />
                  <Route path="/account/reactivate" element={<AccountReactivationPage />} />
                  <Route path="/select-org" element={<OrgSelection />} />
                  <Route path="/system-admin/*" element={<AdminApp />} />
                  <Route element={<AppShell />}>
                    {/* הגדרת כל העמודים */}
                    <Route path="/calendar" element={<CalendarPage />} />
                    <Route path="/calendar/templates" element={<TemplateManagerPage />} />
                    <Route path="/employees" element={<EmployeesPage />} />
                    <Route path="/Employees" element={<Navigate to="/employees" replace />} />
                    <Route path="/services" element={<ServicesPage />} />
                    <Route path="/services/:id" element={<ServiceProfilePage />} />
                    <Route path="/waiting-list" element={<WaitingListPage />} />
                    <Route path="/one-time-customers" element={<OneTimeCustomersPage />} />
                    <Route path="/one-time-customers/:clientProfileId/:tab?" element={<OneTimeCustomersPage />} />
                    <Route path="/students-list" element={<StudentsPage />} />
                    <Route path="/admin/students" element={<Navigate to="/students-list" replace />} />
                    <Route path="/my-students" element={<Navigate to="/students-list" replace />} />
                    <Route path="/instructors" element={<Navigate to="/employees" replace />} />
                    <Route path="/financials" element={<FinancialsPage />} />
                    <Route path="/account" element={<AccountPage />} />
                    <Route path="/forms" element={<FormsListPage />} />
                    <Route path="/forms/shared-blocks" element={<FormBlocksPage />} />
                    <Route path="/forms/shared-blocks/:blockId" element={<FormBlocksPage />} />
                    <Route path="/forms/:formId" element={<FormBuilderPage />} />
                    <Route path="/forms/:formId/preview" element={<FormPreviewPage />} />
                    <Route path="/pending-reports" element={<PendingReportsPage />} />
                    <Route path="/admin/pending-reports" element={<Navigate to="/pending-reports" replace />} />
                    <Route path="/students/:id/:tab?" element={<StudentDetailPage />} />
                    <Route path="/Settings" element={<Settings />} />
                    <Route path="/diagnostics" element={<Diagnostics />} />
                    <Route path="/import-workspaces" element={<ImportWorkspacesListPage />} />
                    <Route path="/import-workspaces/:id" element={<ImportWorkspaceDashboard />} />
                  </Route>
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </HashRouter>
          </OrgProvider>
          </AccountProvider>
        </AuthProvider>
      </SupabaseProvider>
    </RuntimeConfigProvider>
    </DirectionProvider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function renderApp(config = null) {
  if (!isAuthClientInitialized()) {
    throw new Error(
      'renderApp was invoked before initializeAuthClient completed. Ensure bootstrap initializes Supabase first.'
    );
  }

  installNumberInputWheelGuard();
  const root = ReactDOM.createRoot(document.getElementById('root'));

  root.render(
    <React.StrictMode>
      <AppErrorBoundary>
        <App config={config} />
      </AppErrorBoundary>
    </React.StrictMode>,
  );
}

export default App;
