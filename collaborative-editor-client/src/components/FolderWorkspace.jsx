import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import useAuth from '../auth/useAuth';
import BrandEmblem from './BrandEmblem';
import './FolderWorkspace.css';

const SUPPORTED_FORMATS = [
  { extension: '.docx', name: 'Word' },
  { extension: '.xlsx', name: 'Excel' },
  { extension: '.pptx', name: 'PowerPoint' },
  { extension: '.csv', name: 'CSV' },
  { extension: '.md', name: 'Markdown' },
  { extension: '.txt', name: 'Text' },
];
const supportedTypes = new Set(SUPPORTED_FORMATS.map(format => format.extension));
const typeLabels = {
  '.docx': 'DOCX',
  '.xlsx': 'XLSX',
  '.pptx': 'PPTX',
  '.csv': 'CSV',
  '.md': 'MD',
  '.txt': 'TXT',
};

function getExtension(name) {
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index).toLowerCase() : '';
}

function folderNameFromPath(path) {
  return path.split('/')[0] || 'Uploaded folder';
}

function getFileEntryPath(file) {
  return file.webkitRelativePath || file.name;
}

function getFileFromEntry(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function readDirectoryEntries(reader) {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

async function collectEntryFiles(entry, parent = '') {
  if (entry.isFile) {
    const file = await getFileFromEntry(entry);
    return [{ file, relativePath: `${parent}${entry.name}` }];
  }

  if (!entry.isDirectory) return [];
  const directoryPath = `${parent}${entry.name}/`;
  const reader = entry.createReader();
  const children = [];
  while (true) {
    const batch = await readDirectoryEntries(reader);
    if (batch.length === 0) break;
    children.push(...batch);
  }
  const nested = await Promise.all(children.map(child => collectEntryFiles(child, directoryPath)));
  return nested.flat();
}

async function collectDroppedFiles(dataTransfer) {
  const items = Array.from(dataTransfer.items || []);
  if (items.length) {
    const collected = await Promise.all(items.map(async item => {
      const entry = item.webkitGetAsEntry?.();
      if (entry) return collectEntryFiles(entry);
      const file = item.getAsFile?.();
      return file ? [{ file, relativePath: getFileEntryPath(file) }] : [];
    }));
    const files = collected.flat();
    if (files.length) return files;
  }
  return Array.from(dataTransfer.files || []).map(file => ({
    file,
    relativePath: getFileEntryPath(file),
  }));
}

function createGuestEntries(documents) {
  return documents.flatMap(document => {
    const rootEntry = {
      id: `folder-${document.documentId}`,
      documentId: document.documentId,
      name: document.name,
      relativePath: '',
      type: 'folder',
      createdAt: document.createdAt,
    };
    const entries = [rootEntry];
    const folders = new Set();
    document.files.forEach(file => {
      const segments = file.relativePath.split('/');
      let path = '';
      segments.slice(0, -1).forEach(segment => {
        path = path ? `${path}/${segment}` : segment;
        if (folders.has(path)) return;
        folders.add(path);
        entries.push({
          id: `folder-${document.documentId}-${path}`,
          documentId: document.documentId,
          name: segment,
          relativePath: path,
          type: 'folder',
          createdAt: document.createdAt,
        });
      });
      entries.push({
        ...file,
        type: 'file',
      });
    });
    return entries;
  });
}

function uploadWithProgress(token, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const base = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5149';
    request.open('POST', `${base}/api/documents/upload-folder`);
    request.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () => {
      let body;
      try {
        body = JSON.parse(request.responseText);
      } catch {
        body = {};
      }
      if (request.status >= 200 && request.status < 300) {
        resolve(body);
      } else {
        reject(new Error(body.message || `Upload failed (${request.status}).`));
      }
    };
    request.onerror = () => reject(new Error('Upload failed because the API could not be reached.'));
    request.onabort = () => reject(new Error('Upload was cancelled.'));
    request.ontimeout = () => reject(new Error('Upload timed out.'));
    request.timeout = 10 * 60 * 1000;
    if (token) request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.send(formData);
  });
}

export default function FolderWorkspace() {
  const {
    apiFetch,
    auth,
    token,
    isGuest,
    guestDocuments,
    addGuestFolder,
    appendGuestFiles,
    logout,
  } = useAuth();
  const navigate = useNavigate();
  const directoryInput = useRef(null);
  const filesInput = useRef(null);
  const [serverEntries, setServerEntries] = useState([]);
  const [search, setSearch] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState(() => new Set());
  const [activeFolder, setActiveFolder] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const loadFiles = useCallback(async () => {
    if (isGuest) return;
    setLoading(true);
    setError('');
    try {
      const response = await apiFetch('/api/documents');
      if (response.status === 401) throw new Error('Your session expired. Please sign in again.');
      const entries = await response.json();
      if (!response.ok) throw new Error(entries.message || 'Could not load your workspace.');
      setServerEntries(Array.isArray(entries) ? entries : []);
    } catch (loadError) {
      setError(loadError.message || 'Could not load your workspace.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, isGuest]);

  useEffect(() => {
    let isActive = true;
    const timer = window.setTimeout(() => {
      if (isActive) void loadFiles();
    }, 0);
    return () => {
      isActive = false;
      window.clearTimeout(timer);
    };
  }, [loadFiles]);

  const entries = useMemo(
    () => isGuest ? createGuestEntries(guestDocuments) : serverEntries,
    [guestDocuments, isGuest, serverEntries],
  );
  const itemCount = useMemo(() => {
    const rootNames = new Map(entries
      .filter(entry => entry.type === 'folder' && !entry.relativePath)
      .map(entry => [String(entry.documentId), entry.name]));
    return entries.filter(entry => !(
      entry.type === 'folder'
      && entry.relativePath === rootNames.get(String(entry.documentId))
    )).length;
  }, [entries]);

  const visibleEntries = useMemo(() => {
    const query = search.trim().toLowerCase();
    const rootNames = new Map(entries
      .filter(entry => entry.type === 'folder' && !entry.relativePath)
      .map(entry => [String(entry.documentId), entry.name]));
    const treeEntries = entries
      .map(entry => {
        const rootName = rootNames.get(String(entry.documentId));
        const relativePath = entry.relativePath || '';
        const isRepeatedRoot = entry.type === 'folder' && relativePath === rootName;
        const treePath = rootName && relativePath.startsWith(`${rootName}/`)
          ? relativePath.slice(rootName.length + 1)
          : isRepeatedRoot ? '' : relativePath;
        return { ...entry, treePath, isRepeatedRoot };
      })
      .filter(entry => !entry.isRepeatedRoot);
    return treeEntries
      .filter(entry => {
        if (query && !`${entry.name} ${entry.treePath}`.toLowerCase().includes(query)) return false;
        if (query) return true;
        const ancestors = entry.treePath ? entry.treePath.split('/').slice(0, -1) : [];
        for (let i = 0; i <= ancestors.length; i += 1) {
          const ancestorPath = ancestors.slice(0, i).join('/');
          const ancestor = treeEntries.find(candidate =>
            candidate.documentId === entry.documentId
            && candidate.type === 'folder'
            && candidate.treePath === ancestorPath);
          if (ancestor && collapsedFolders.has(ancestor.id)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.documentId !== b.documentId) return String(a.documentId).localeCompare(String(b.documentId));
        const pathCompare = a.treePath.localeCompare(b.treePath, undefined, { numeric: true });
        if (pathCompare !== 0) return pathCompare;
        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  }, [collapsedFolders, entries, search]);

  const handleUpload = async (incoming) => {
    const selectedUploads = incoming
      .filter(item => item?.file && item.relativePath)
      .map(item => ({ file: item.file, relativePath: item.relativePath.replace(/\\/g, '/') }));
    if (!selectedUploads.length) {
      setError('No files found. Choose files or a folder that contains files.');
      return;
    }

    const uploads = selectedUploads.map(item => ({
      ...item,
      relativePath: activeFolder?.relativePath
        ? `${activeFolder.relativePath}/${item.relativePath}`
        : item.relativePath,
    }));
    const paths = uploads.map(item => item.relativePath);
    const folderName = activeFolder
      ? activeFolder.name
      : paths.every(path => !path.includes('/'))
        ? 'Uploaded files'
        : folderNameFromPath(paths[0]);
    setError('');
    setProgress({
      value: 0,
      label: activeFolder ? `Preparing upload to ${activeFolder.name}` : `Preparing ${folderName}`,
    });

    if (isGuest) {
      const files = uploads.map(item => item.file);
      const documentId = activeFolder
        ? activeFolder.documentId
        : addGuestFolder(files, paths, folderName);
      if (activeFolder) appendGuestFiles(documentId, files, paths);
      setProgress({ value: 100, label: activeFolder ? 'Files added to folder' : 'Ready in this browser session' });
      window.setTimeout(() => setProgress(null), 1200);
      if (!activeFolder) {
        setCollapsedFolders(current => {
          const next = new Set(current);
          next.delete(`folder-${documentId}`);
          return next;
        });
      }
      return;
    }

    const formData = new FormData();
    uploads.forEach(({ file, relativePath }) => {
      formData.append('Files', file, file.name);
      formData.append('relativePaths[]', relativePath);
    });
    formData.append('FolderName', folderName);
    if (activeFolder) formData.append('DocumentId', String(activeFolder.documentId));
    const progressLabel = activeFolder ? `Uploading to ${activeFolder.name}` : `Uploading ${folderName}`;
    setProgress({ value: 0, label: progressLabel });

    try {
      await uploadWithProgress(token, formData, value => {
        setProgress({ value, label: progressLabel });
      });
      setProgress({ value: 100, label: 'Upload complete' });
      await loadFiles();
      window.setTimeout(() => setProgress(null), 1500);
    } catch (uploadError) {
      setProgress(null);
      setError(uploadError.message || 'Upload failed.');
    }
  };

  const handleFolderSelection = async (event) => {
    const input = event.currentTarget;
    try {
      const selected = Array.from(input.files || []);
      if (selected.length) {
        await handleUpload(selected.map(file => ({
          file,
          relativePath: getFileEntryPath(file),
        })));
        return;
      }

      const entries = Array.from(input.webkitEntries || []);
      const files = (await Promise.all(entries.map(entry => collectEntryFiles(entry)))).flat();
      if (files.length) {
        await handleUpload(files);
        return;
      }

      setError('The folder picker returned no files. Select a folder that contains files, or drop files or a folder into the upload area.');
    } catch (selectionError) {
      setError(selectionError.message || 'Could not read the selected folder.');
    } finally {
      input.value = '';
    }
  };

  const handleFilesSelection = async (event) => {
    const input = event.currentTarget;
    try {
      const selected = Array.from(input.files || []);
      if (!selected.length) {
        setError('No files were selected.');
        return;
      }
      await handleUpload(selected.map(file => ({ file, relativePath: file.name })));
    } catch (selectionError) {
      setError(selectionError.message || 'Could not read the selected files.');
    } finally {
      input.value = '';
    }
  };

  const handleDrop = async (event) => {
    event.preventDefault();
    setIsDragging(false);
    try {
      const droppedFiles = await collectDroppedFiles(event.dataTransfer);
      await handleUpload(droppedFiles);
    } catch (dropError) {
      setError(dropError.message || 'Could not read the dropped folder.');
    }
  };

  const openFile = (entry) => {
    navigate(`/document/${encodeURIComponent(entry.documentId)}?fileId=${encodeURIComponent(entry.id)}&extension=${encodeURIComponent(entry.extension || getExtension(entry.name))}&fileName=${encodeURIComponent(entry.name)}`, {
      state: { file: entry.file || null },
    });
  };

  const toggleFolder = (entry) => {
    setCollapsedFolders(current => {
      const next = new Set(current);
      if (next.has(entry.id)) next.delete(entry.id);
      else next.add(entry.id);
      return next;
    });
  };

  return (
    <main className="workspace-page">
      <header className="workspace-header">
        <Link className="workspace-brand" to="/workspace" aria-label="Collabspace home">
          <BrandEmblem className="workspace-brand__mark" />
          <span>Collabspace</span>
        </Link>
        <div className="workspace-user">
          <span className="workspace-user__avatar" title={auth?.name}>
            {(auth?.name || 'U').trim().slice(0, 1).toUpperCase()}
          </span>
          <span className="workspace-user__name">{auth?.name}</span>
          {isGuest && <span className="workspace-guest-badge">Guest</span>}
          <button className="workspace-logout" type="button" onClick={logout}>Sign out</button>
        </div>
      </header>

      <section className="workspace-intro">
        <div>
          <p className="workspace-eyebrow">Your space</p>
          <h1>Folder workspace</h1>
          <p>Bring your documents together and open any file in the collaborative editor.</p>
        </div>
        <button className="workspace-upload-button" type="button" onClick={() => directoryInput.current?.click()}>
          <span aria-hidden="true">＋</span> Upload folder
        </button>
        <input
          ref={directoryInput}
          className="workspace-directory-input"
          type="file"
          webkitdirectory=""
          directory=""
          multiple
          onChange={handleFolderSelection}
          aria-label="Choose a folder to upload"
        />
        <input
          ref={filesInput}
          className="workspace-files-input"
          type="file"
          multiple
          accept={SUPPORTED_FORMATS.map(format => format.extension).join(',')}
          onChange={handleFilesSelection}
          aria-label="Choose files to upload"
        />
      </section>

      {isGuest && (
        <div className="workspace-guest-notice">
          Guest uploads stay in this tab’s memory and are cleared on refresh. Sign in to upload files to your account.
        </div>
      )}
      {error && <div className="workspace-error" role="alert">{error}</div>}

      <section
        className={`workspace-dropzone ${isDragging ? 'is-dragging' : ''}`}
        onDragEnter={event => { event.preventDefault(); setIsDragging(true); }}
        onDragOver={event => event.preventDefault()}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setIsDragging(false);
        }}
        onDrop={handleDrop}
        aria-label="File and folder upload drop zone"
      >
        <span className="workspace-dropzone__icon" aria-hidden="true">↥</span>
        <div>
          <strong>Drop files or a folder here to upload</strong>
          <p>Folder structure is preserved. Choose a destination folder in the file tree before uploading to it.</p>
          <p className="workspace-upload-destination" aria-live="polite">
            Upload destination: <strong>{activeFolder ? activeFolder.name : 'Workspace root'}</strong>
            {activeFolder && (
              <button
                className="workspace-upload-destination__reset"
                type="button"
                onClick={() => setActiveFolder(null)}
              >
                Use workspace root
              </button>
            )}
          </p>
          <div className="supported-formats" aria-label="Supported file formats">
            <span className="supported-formats__label">Supported formats:</span>
            {SUPPORTED_FORMATS.map(format => (
              <span className="format-chip" key={format.extension} title={format.name}>
                {format.extension}
              </span>
            ))}
            <span className="supported-formats__note">Other files remain in the folder tree.</span>
          </div>
        </div>
        <div className="workspace-dropzone__actions">
          <button type="button" onClick={() => filesInput.current?.click()}>Browse files</button>
          <button type="button" onClick={() => directoryInput.current?.click()}>Browse folders</button>
        </div>
      </section>

      {progress && (
        <div className="workspace-progress" role="status" aria-live="polite">
          <div className="workspace-progress__copy">
            <span>{progress.label}</span>
            <span>{progress.value}%</span>
          </div>
          <div className="workspace-progress__track">
            <span style={{ width: `${progress.value}%` }} />
          </div>
        </div>
      )}

      <section className="workspace-files" aria-label="Files and folders">
        <div className="workspace-files__heading">
          <div>
            <h2>Files</h2>
            <span>{itemCount} items</span>
          </div>
          <label className="workspace-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search files and folders"
              aria-label="Search files and folders"
            />
          </label>
        </div>

        <div className="workspace-tree">
          {loading ? (
            <p className="workspace-empty">Loading your workspace…</p>
          ) : visibleEntries.length === 0 ? (
            <div className="workspace-empty">
              {!search && <BrandEmblem className="workspace-empty__emblem" />}
              <strong>{search ? 'No matching files' : 'Your workspace is ready'}</strong>
              <p>{search ? 'Try a different search.' : 'Upload files or a folder to see them here.'}</p>
            </div>
          ) : visibleEntries.map(entry => {
            const depth = entry.treePath
              ? Math.max(0, entry.treePath.split('/').length - (entry.type === 'file' ? 1 : 0))
              : 0;
            const extension = (entry.extension || getExtension(entry.name)).toLowerCase();
            const supported = supportedTypes.has(extension);
            return (
              <div
                className={`workspace-tree-row workspace-tree-row--${entry.type}`}
                key={`${entry.documentId}-${entry.id}`}
                style={{ '--tree-depth': depth }}
              >
                {entry.type === 'folder' ? (
                  <button
                    className={`workspace-tree-item workspace-tree-item--folder ${activeFolder?.documentId === entry.documentId && activeFolder.relativePath === entry.relativePath ? 'is-upload-target' : ''}`}
                    type="button"
                    onClick={() => {
                      toggleFolder(entry);
                      setActiveFolder({
                        documentId: entry.documentId,
                        relativePath: entry.relativePath || '',
                        name: entry.name,
                      });
                    }}
                    aria-expanded={!collapsedFolders.has(entry.id)}
                    aria-pressed={activeFolder?.documentId === entry.documentId && activeFolder.relativePath === entry.relativePath}
                  >
                    <span className={`workspace-chevron ${collapsedFolders.has(entry.id) ? '' : 'is-open'}`} aria-hidden="true">›</span>
                    <span className="workspace-folder-icon" aria-hidden="true">▰</span>
                    <span className="workspace-entry-name">{entry.name}</span>
                    {depth === 0 && <span className="workspace-item-count">{entry.fileCount ?? ''}</span>}
                  </button>
                ) : (
                  <button className="workspace-tree-item workspace-tree-item--file" type="button" onClick={() => openFile(entry)}>
                    <span className="workspace-tree-spacer" />
                    <span className={`workspace-file-icon ${supported ? `file-type-${extension.slice(1)}` : ''}`} aria-hidden="true">▤</span>
                    <span className="workspace-entry-name">{entry.name}</span>
                    {supported && <span className={`workspace-file-badge file-badge-${extension.slice(1)}`}>{typeLabels[extension]}</span>}
                    <span className="workspace-file-size">{formatFileSize(entry.sizeBytes)}</span>
                    <span className="workspace-open-icon" aria-hidden="true">↗</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
      <footer className="workspace-footer">Private by default · Shared document links open the same collaboration space</footer>
    </main>
  );
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
