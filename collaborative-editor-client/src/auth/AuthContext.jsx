import { useCallback, useMemo, useState } from 'react';
import AuthContext from './contextStore';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5149';

function readStoredAuth() {
  try {
    const stored = localStorage.getItem('collaborative-editor-auth')
      || sessionStorage.getItem('collaborative-editor-auth');
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

function getFileExtension(name) {
  const fileName = name.split('/').at(-1) || '';
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot).toLowerCase() : '';
}

async function readResponse(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.message || `Request failed (${response.status}).`);
  }
  return body;
}

export function AuthProvider({ children }) {
  const [auth, setAuth] = useState(readStoredAuth);
  const [guestDocuments, setGuestDocuments] = useState([]);

  const apiFetch = useCallback((path, options = {}) => {
    const headers = new Headers(options.headers);
    if (auth?.token && options.auth !== false) {
      headers.set('Authorization', `Bearer ${auth.token}`);
    }
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const fetchOptions = { ...options };
    delete fetchOptions.auth;
    return fetch(`${API_BASE_URL}${path}`, { ...fetchOptions, headers });
  }, [auth]);

  const saveAuth = useCallback((nextAuth) => {
    setAuth(nextAuth);
    try {
      if (nextAuth?.token) {
        localStorage.setItem('collaborative-editor-auth', JSON.stringify(nextAuth));
        sessionStorage.removeItem('collaborative-editor-auth');
      } else if (nextAuth?.isGuest) {
        localStorage.removeItem('collaborative-editor-auth');
        sessionStorage.setItem('collaborative-editor-auth', JSON.stringify(nextAuth));
      } else {
        localStorage.removeItem('collaborative-editor-auth');
        sessionStorage.removeItem('collaborative-editor-auth');
      }
    } catch (error) {
      console.warn('Unable to persist authentication state in this browser.', error);
    }
  }, []);

  const login = useCallback(async (email, password) => {
    const response = await apiFetch('/api/auth/login', {
      method: 'POST',
      auth: false,
      body: JSON.stringify({ email, password }),
    });
    const result = await readResponse(response);
    saveAuth({
      token: result.token,
      name: result.name || result.username || email,
      email: result.email || email,
      isGuest: false,
    });
  }, [apiFetch, saveAuth]);

  const register = useCallback(async (name, email, password) => {
    const response = await apiFetch('/api/auth/register', {
      method: 'POST',
      auth: false,
      body: JSON.stringify({ name, email, password }),
    });
    const result = await readResponse(response);
    saveAuth({
      token: result.token,
      name: result.name || name,
      email: result.email || email,
      isGuest: false,
    });
  }, [apiFetch, saveAuth]);

  const enterGuestMode = useCallback((name) => {
    const guestName = name.trim() || `Guest ${Math.floor(100 + Math.random() * 900)}`;
    saveAuth({ token: null, name: guestName, email: '', isGuest: true });
  }, [saveAuth]);

  const logout = useCallback(() => {
    saveAuth(null);
    setGuestDocuments([]);
  }, [saveAuth]);

  const addGuestFolder = useCallback((files, relativePaths, folderName) => {
    const documentId = `guest-${crypto.randomUUID()}`;
    const timestamp = new Date().toISOString();
    const newFiles = files.map((file, index) => ({
      id: `guest-file-${crypto.randomUUID()}`,
      documentId,
      name: relativePaths[index].split('/').at(-1),
      relativePath: relativePaths[index],
      extension: getFileExtension(relativePaths[index]),
      sizeBytes: file.size,
      createdAt: timestamp,
      file,
    }));
    setGuestDocuments(current => [...current, {
      documentId,
      name: folderName,
      createdAt: timestamp,
      files: newFiles,
    }]);
    return documentId;
  }, []);

  const appendGuestFiles = useCallback((documentId, files, relativePaths) => {
    const timestamp = new Date().toISOString();
    const newFiles = files.map((file, index) => ({
      id: `guest-file-${crypto.randomUUID()}`,
      documentId,
      name: relativePaths[index].split('/').at(-1),
      relativePath: relativePaths[index],
      extension: getFileExtension(relativePaths[index]),
      sizeBytes: file.size,
      createdAt: timestamp,
      file,
    }));
    setGuestDocuments(current => current.map(document => (
      document.documentId === documentId
        ? { ...document, files: [...document.files, ...newFiles] }
        : document
    )));
  }, []);

  const accessTokenFactory = useCallback(async () => auth?.token || '', [auth?.token]);

  const value = useMemo(() => ({
    auth,
    token: auth?.token || null,
    isGuest: Boolean(auth?.isGuest),
    name: auth?.name || '',
    email: auth?.email || '',
    apiFetch,
    login,
    register,
    enterGuestMode,
    logout,
    accessTokenFactory,
    guestDocuments,
    addGuestFolder,
    appendGuestFiles,
  }), [auth, apiFetch, login, register, enterGuestMode, logout, accessTokenFactory, guestDocuments, addGuestFolder, appendGuestFiles]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
