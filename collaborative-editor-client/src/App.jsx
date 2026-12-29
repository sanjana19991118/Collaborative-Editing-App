import { BrowserRouter as Router, Navigate, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext';
import useAuth from './auth/useAuth';
import Editor from './components/Editor';
import FolderWorkspace from './components/FolderWorkspace';
import LoginView from './components/LoginView';

function DocumentRoute() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const { auth } = useAuth();
  const location = useLocation();

  if (auth?.isGuest && !String(id).startsWith('guest-')) {
    const returnTo = location.pathname + location.search;
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: returnTo, returnTo, requireSignIn: true }}
      />
    );
  }

  if (!auth) {
    const returnTo = location.pathname + location.search;
    return <Navigate to="/login" replace state={{ from: returnTo, returnTo }} />;
  }

  return (
    <Editor
      documentId={id}
      fileId={searchParams.get('fileId') || ''}
      extension={searchParams.get('extension') || ''}
      fileName={searchParams.get('fileName') || ''}
      initialFile={location.state?.file || null}
    />
  );
}

function LoginRoute() {
  const { auth } = useAuth();
  const location = useLocation();
  const requireSignIn = Boolean(location.state?.requireSignIn);
  if (!auth?.token && (!auth?.isGuest || requireSignIn)) {
    return <LoginView signInOnly={requireSignIn} />;
  }
  return <Navigate to={location.state?.returnTo || location.state?.from || '/workspace'} replace />;
}

function AppRoutes() {
  const { auth } = useAuth();

  return (
    <Routes>
      <Route path="/" element={<Navigate to={auth ? '/workspace' : '/login'} replace />} />
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/workspace" element={auth ? <FolderWorkspace /> : <Navigate to="/login" replace />} />
      <Route path="/document/:id" element={<DocumentRoute />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Router>
        <AppRoutes />
      </Router>
    </AuthProvider>
  );
}
