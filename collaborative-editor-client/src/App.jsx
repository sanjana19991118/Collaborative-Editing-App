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

  if (!auth) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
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

function AppRoutes() {
  const { auth } = useAuth();

  return (
    <Routes>
      <Route path="/" element={<Navigate to={auth ? '/workspace' : '/login'} replace />} />
      <Route path="/login" element={auth ? <Navigate to="/workspace" replace /> : <LoginView />} />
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
