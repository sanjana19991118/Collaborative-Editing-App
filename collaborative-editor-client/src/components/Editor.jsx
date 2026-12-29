import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';
import { HubConnectionBuilder, HubConnectionState } from '@microsoft/signalr';
import { Collaboration } from '@tiptap/extension-collaboration';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import LinkExtension from '@tiptap/extension-link';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import useAuth from '../auth/useAuth';
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import './Editor.css';

const identityNames = [
  'Alex', 'Avery', 'Casey', 'Jordan', 'Morgan', 'Riley', 'Sam', 'Taylor',
];
const identityColors = [
  '#3E2F59', '#DBB0CF', '#C6ED58', '#72577F', '#A77D9F', '#829B32',
  '#59436F', '#E5C6DC',
];
const remoteCursorPluginKey = new PluginKey('remoteCursors');

function getCursorLabelColor(color) {
  const normalized = color.replace('#', '');
  const channels = normalized.match(/.{2}/g)?.map(channel => Number.parseInt(channel, 16) / 255);
  if (!channels || channels.length !== 3 || channels.some(channel => Number.isNaN(channel))) {
    return '#FCFBFB';
  }
  const luminance = channels
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index], 0);
  return luminance > 0.42 ? '#3E2F59' : '#FCFBFB';
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < arr.length; i += chunkSize) {
    binary += String.fromCharCode(...arr.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getSessionUser(preferredName) {
  const storageKey = 'collaborative-editor-user';
  try {
    const stored = sessionStorage.getItem(storageKey);
    if (stored) {
      const user = JSON.parse(stored);
      if (identityColors.includes(user.color?.toUpperCase())) {
        return { ...user, name: preferredName || user.name, color: user.color.toUpperCase() };
      }
    }

    const index = Math.floor(Math.random() * identityNames.length);
    const user = {
      name: preferredName || `${identityNames[index]} ${Math.floor(10 + Math.random() * 90)}`,
      color: identityColors[index],
    };
    sessionStorage.setItem(storageKey, JSON.stringify(user));
    return user;
  } catch {
    const index = Math.floor(Math.random() * identityNames.length);
    return {
      name: `${identityNames[index]} ${Math.floor(10 + Math.random() * 90)}`,
      color: identityColors[index],
    };
  }
}

function getRemoteDecorations(doc, awareness) {
  const decorations = [];
  awareness.getStates().forEach((state, clientId) => {
    if (clientId === awareness.clientID || !state.cursor || !state.user) return;
    const { anchor, head } = state.cursor;
    if (!Number.isInteger(anchor) || !Number.isInteger(head)) return;
    if (anchor < 0 || head < 0 || anchor > doc.content.size || head > doc.content.size) return;

    const color = /^#[\da-f]{6}$/i.test(state.user.color) ? state.user.color : '#3E2F59';
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    if (from !== to) {
      decorations.push(Decoration.inline(from, to, {
        class: 'remote-selection',
        style: `--remote-color: ${color}`,
      }, { inclusiveStart: false, inclusiveEnd: false }));
    }

    decorations.push(Decoration.widget(head, () => {
      const caret = document.createElement('span');
      caret.className = 'remote-caret';
      caret.style.setProperty('--remote-color', color);
      caret.style.setProperty('--remote-label-color', getCursorLabelColor(color));
      caret.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'remote-caret__label';
      label.textContent = state.user.name || 'Collaborator';
      caret.append(label);
      return caret;
    }, { key: `remote-caret-${clientId}`, side: 1 }));
  });
  return DecorationSet.create(doc, decorations);
}

const RemoteCursors = Extension.create({
  name: 'remoteCursors',

  addOptions() {
    return { awareness: null };
  },

  addProseMirrorPlugins() {
    const { awareness } = this.options;
    if (!awareness) return [];

    return [new Plugin({
      key: remoteCursorPluginKey,
      state: {
        init: (_, state) => getRemoteDecorations(state.doc, awareness),
        apply: (transaction, decorations, _oldState, newState) => {
          if (transaction.docChanged) return decorations.map(transaction.mapping, newState.doc);
          if (transaction.getMeta(remoteCursorPluginKey)) {
            return getRemoteDecorations(newState.doc, awareness);
          }
          return decorations;
        },
      },
      props: {
        decorations: state => remoteCursorPluginKey.getState(state),
      },
      view: view => {
        const handleAwarenessChange = () => {
          view.dispatch(view.state.tr.setMeta(remoteCursorPluginKey, true));
        };
        awareness.on('change', handleAwarenessChange);
        return {
          destroy: () => awareness.off('change', handleAwarenessChange),
        };
      },
    })];
  },
});

function getInitials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
}

function workbookToSheets(workbook) {
  return {
    sheets: workbook.SheetNames.map(name => ({
      name,
      rows: XLSX.utils.sheet_to_json(workbook.Sheets[name], {
        header: 1,
        raw: false,
        defval: '',
      }).map(row => row.map(value => String(value ?? ''))),
    })),
  };
}

function readFileAsArrayBuffer(file) {
  return file.arrayBuffer();
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function columnLabel(index) {
  let number = index + 1;
  let label = '';
  while (number > 0) {
    number -= 1;
    label = String.fromCharCode(65 + (number % 26)) + label;
    number = Math.floor(number / 26);
  }
  return label;
}

export default function Editor({
  documentId,
  extension = '',
  fileName = '',
  fileId = '',
  initialFile = null,
}) {
  const { accessTokenFactory, apiFetch, name: accountName } = useAuth();
  const navigate = useNavigate();
  const viewMode = ['.xlsx', '.csv'].includes(extension.toLowerCase())
    ? 'sheet'
    : extension.toLowerCase() === '.pptx' ? 'slides' : 'doc';
  const [connectionStatus, setConnectionStatus] = useState(() => ({
    documentId,
    state: 'connecting',
  }));
  const [copyState, setCopyState] = useState('idle');
  const [activeSheet, setActiveSheet] = useState(0);
  const [sheetData, setSheetData] = useState({ sheets: [] });
  const [showSheetNotes, setShowSheetNotes] = useState(false);
  const [activeSlide, setActiveSlide] = useState(0);
  const [slideData, setSlideData] = useState([]);
  const [leaveError, setLeaveError] = useState('');
  const [isLeaving, setIsLeaving] = useState(false);
  const connectionState = connectionStatus.documentId === documentId
    ? connectionStatus.state
    : 'connecting';

  // 1. Initialize Yjs document state locally
  const [ydoc] = useState(() => new Y.Doc());
  const [user] = useState(() => getSessionUser(accountName));
  const [presenceUsers, setPresenceUsers] = useState([]);
  const [activityToast, setActivityToast] = useState('');
  const awareness = useMemo(() => new Awareness(ydoc), [ydoc]);
  const localCursor = useRef({ anchor: 0, head: 0 });
  const sheetContent = useMemo(() => ydoc.getMap('spreadsheetContent'), [ydoc]);
  const leaveDocumentRef = useRef(null);

  // 2. Setup TipTap Editor with Yjs Collaboration extension
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false, underline: false }),
      Underline,
      Highlight.configure({ multicolor: true }),
      TextStyle,
      Color,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TaskList,
      TaskItem.configure({ nested: true }),
      LinkExtension.configure({ openOnClick: false, autolink: true }),
      Collaboration.configure({
        document: ydoc,
      }),
      RemoteCursors.configure({ awareness }),
    ],
  });

  useEffect(() => {
    if (!editor || !fileId) return undefined;
    let isActive = true;
    const sharedSheetKey = `file:${fileId}`;

    const loadFile = async () => {
      try {
        let buffer;
        if (initialFile) {
          buffer = await readFileAsArrayBuffer(initialFile);
        } else {
          const response = await apiFetch(`/api/documents/${encodeURIComponent(fileId)}/content`);
          if (!response.ok) {
            throw new Error(`Unable to load file content (${response.status}).`);
          }
          buffer = await response.arrayBuffer();
        }
        if (!isActive) return;

        if (viewMode === 'sheet') {
          const shared = sheetContent.get(sharedSheetKey);
          if (shared) {
            setSheetData(JSON.parse(shared));
            return;
          }
          const workbook = XLSX.read(buffer, { type: 'array' });
          const parsed = workbookToSheets(workbook);
          if (parsed.sheets.length === 0) {
            parsed.sheets.push({ name: 'Sheet1', rows: [['']] });
          }
          if (isActive) sheetContent.set(sharedSheetKey, JSON.stringify(parsed));
          setSheetData(parsed);
          return;
        }

        if (viewMode === 'slides') {
          const archive = await JSZip.loadAsync(buffer);
          const slideFiles = Object.values(archive.files)
            .map(file => {
              const match = file.name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
              return match ? { file, number: Number(match[1]) } : null;
            })
            .filter(Boolean)
            .sort((a, b) => a.number - b.number);
          const slides = await Promise.all(slideFiles.map(async ({ file, number }) => {
            const xml = await file.async('text');
            const document = new DOMParser().parseFromString(xml, 'application/xml');
            const paragraphs = Array.from(document.getElementsByTagNameNS(
              'http://schemas.openxmlformats.org/drawingml/2006/main',
              'p',
            )).map(paragraph => Array.from(paragraph.getElementsByTagNameNS(
              'http://schemas.openxmlformats.org/drawingml/2006/main',
              't',
            )).map(text => text.textContent || '').join('')).filter(Boolean);
            return { number, paragraphs };
          }));
          if (isActive) {
            setSlideData(slides);
            setActiveSlide(0);
          }
          return;
        }

        if (!editor.isEmpty) return;
        if (extension.toLowerCase() === '.docx') {
          const mammoth = await import('mammoth');
          const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
          if (isActive && editor.isEmpty && result.value) editor.commands.setContent(result.value);
        } else if (extension.toLowerCase() === '.txt' || extension.toLowerCase() === '.md') {
          const text = new TextDecoder().decode(buffer);
          if (isActive && text) editor.commands.setContent(text.split(/\r?\n/).map(line => `<p>${escapeHtml(line) || '<br>'}</p>`).join(''));
        }
      } catch (error) {
        if (isActive) {
          console.error('Unable to import file into the editor.', error);
          setActivityToast(`Could not import ${fileName || 'file'}; you can still edit notes.`);
        }
      }
    };

    loadFile();
    return () => {
      isActive = false;
    };
  }, [apiFetch, editor, extension, fileId, fileName, initialFile, sheetContent, viewMode]);

  useEffect(() => {
    const handleSheetUpdate = (event) => {
      if (!event.keysChanged.has(`file:${fileId}`)) return;
      const shared = sheetContent.get(`file:${fileId}`);
      if (!shared) return;
      try {
        setSheetData(JSON.parse(shared));
      } catch (error) {
        console.error('Unable to apply shared spreadsheet changes.', error);
      }
    };
    sheetContent.observe(handleSheetUpdate);
    return () => sheetContent.unobserve(handleSheetUpdate);
  }, [fileId, sheetContent]);

  useEffect(() => {
    awareness.setLocalStateField('user', {
      name: user.name,
      color: user.color,
      connectionId: null,
    });
  }, [awareness, user]);

  useEffect(() => {
    if (!editor) return undefined;
    const updateLocalCursor = () => {
      const { anchor, head } = editor.state.selection;
      localCursor.current = { anchor, head };
      awareness.setLocalStateField('cursor', localCursor.current);
    };
    editor.on('selectionUpdate', updateLocalCursor);
    updateLocalCursor();
    return () => editor.off('selectionUpdate', updateLocalCursor);
  }, [editor, awareness]);

  // 3. Connect to .NET SignalR Hub & Sync Yjs Updates
  useEffect(() => {
    const docId = String(documentId);
    const hubUrl = import.meta.env.VITE_SIGNALR_HUB_URL || 'http://localhost:5149/documentHub';
    const connection = new HubConnectionBuilder()
      .withUrl(hubUrl, { accessTokenFactory })
      .withAutomaticReconnect()
      .build();

    const updateConnectionState = (state) => setConnectionStatus({ documentId, state });
    let isActive = true;
    let isJoined = false;
    let startPromise = null;
    let awarenessTimer = null;
    let toastTimer = null;
    let lastPresence = [];
    const remoteClientIds = new Map();

    const showActivity = (message) => {
      setActivityToast(message);
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => setActivityToast(''), 2500);
    };

    const handleReconnecting = () => {
      isJoined = false;
      updateConnectionState('reconnecting');
    };

    function syncLocalAwareness() {
      awareness.setLocalStateField('user', {
        name: user.name,
        color: user.color,
        connectionId: connection.connectionId,
      });
      awareness.setLocalStateField('cursor', localCursor.current);
    }

    const handleReconnected = () => {
      updateConnectionState('connected');
      connection.invoke('JoinDocument', docId, user.name, user.color)
        .then(() => {
          if (!isActive) return;
          isJoined = true;
          syncLocalAwareness();
          sendAwareness();
          sendDocumentState();
        })
        .catch((error) => console.error('Unable to rejoin document: ', error));
    };

    const handleClose = () => {
      isJoined = false;
      awareness.setLocalState(null);
      updateConnectionState('disconnected');
    };

    const sendDocumentState = () => {
      if (!isActive || !isJoined || connection.state !== HubConnectionState.Connected) return;
      const state = Y.encodeStateAsUpdate(ydoc);
      if (state.byteLength === 0) return;
      connection.invoke('SendChanges', docId, bytesToBase64(state))
        .catch(error => console.error('Document state sync failed: ', error));
    };

    const handleReceiveChanges = (payload) => {
      if (!payload) return;
      const update = typeof payload === 'string'
        ? base64ToBytes(payload)
        : new Uint8Array(payload);
      if (update.byteLength === 0) return;
      Y.applyUpdate(ydoc, update, 'remote');
    };

    const handlePresenceUpdated = (users) => {
      const nextPresence = Array.isArray(users) ? users : [];
      const previousConnectionIds = new Set(lastPresence.map(person => person.connectionId ?? person.ConnectionId));
      const hasNewCollaborator = nextPresence.some(person => {
        const connectionId = person.connectionId ?? person.ConnectionId;
        return connectionId !== connection.connectionId && !previousConnectionIds.has(connectionId);
      });
      setPresenceUsers(nextPresence);
      lastPresence = nextPresence;
      if (hasNewCollaborator) sendDocumentState();
    };

    const handleUserJoined = (collaborator) => {
      const name = collaborator?.displayName || collaborator?.DisplayName || 'A collaborator';
      showActivity(`${name} joined`);
    };

    const handleUserLeft = (connectionId) => {
      const departed = lastPresence.find(person => person.connectionId === connectionId);
      const name = departed?.displayName || 'A collaborator';
      const clientIds = [];
      const knownClientId = remoteClientIds.get(connectionId);
      if (knownClientId !== undefined) clientIds.push(knownClientId);
      awareness.getStates().forEach((state, clientId) => {
        if (state.user?.connectionId === connectionId && !clientIds.includes(clientId)) {
          clientIds.push(clientId);
        }
      });
      remoteClientIds.delete(connectionId);
      if (clientIds.length > 0) removeAwarenessStates(awareness, clientIds, 'remote');
      showActivity(`${name} left`);
    };

    const handleReceiveAwareness = (connectionId, awarenessBase64) => {
      try {
        if (!awarenessBase64) return;
        const update = base64ToBytes(awarenessBase64);
        if (update.byteLength === 0) return;
        applyAwarenessUpdate(awareness, update, 'remote');
        awareness.getStates().forEach((state, clientId) => {
          if (state.user?.connectionId === connectionId) {
            remoteClientIds.set(connectionId, clientId);
          }
        });
      } catch (error) {
        console.warn('Ignoring malformed awareness frame: ', error);
      }
    };

    const sendAwareness = () => {
      window.clearTimeout(awarenessTimer);
      if (!isActive || !isJoined || connection.state !== HubConnectionState.Connected) return;
      try {
        const update = encodeAwarenessUpdate(awareness, [ydoc.clientID]);
        connection.invoke('SendAwareness', docId, bytesToBase64(update))
          .catch(error => console.error('SendAwareness failed: ', error));
      } catch (error) {
        console.warn('Unable to encode awareness update: ', error);
      }
    };

    const handleAwarenessUpdate = ({ origin }) => {
      if (origin === 'remote' || !isJoined) return;
      window.clearTimeout(awarenessTimer);
      awarenessTimer = window.setTimeout(sendAwareness, 80);
    };

    const handleDocumentUpdate = (update, origin) => {
      if (origin === 'remote' || !isJoined) return;
      if (connection.state !== HubConnectionState.Connected) return;
      if (!update || update.byteLength === 0) return;
      const patchBase64 = bytesToBase64(update);
      connection.invoke('SendChanges', docId, patchBase64)
        .catch((err) => console.error('SendChanges failed: ', err));
    };

    const leaveDocument = async () => {
      await Promise.resolve(startPromise).catch(() => {});
      if (!isJoined || connection.state !== HubConnectionState.Connected) return;
      isJoined = false;
      await connection.invoke('LeaveDocument', docId);
    };
    leaveDocumentRef.current = leaveDocument;

    connection.onreconnecting(handleReconnecting);
    connection.onreconnected(handleReconnected);
    connection.onclose(handleClose);
    connection.on('ReceiveChanges', handleReceiveChanges);
    connection.on('PresenceUpdated', handlePresenceUpdated);
    connection.on('UserJoined', handleUserJoined);
    connection.on('UserLeft', handleUserLeft);
    connection.on('ReceiveAwareness', handleReceiveAwareness);
    ydoc.on('update', handleDocumentUpdate);
    awareness.on('update', handleAwarenessUpdate);

    startPromise = connection.start()
      .then(() => {
        if (!isActive) return;
        updateConnectionState('connected');
        console.log('Connected to SignalR Hub!');
        return connection.invoke('JoinDocument', docId, user.name, user.color);
      })
      .then(() => {
        if (!isActive) return;
        isJoined = true;
        syncLocalAwareness();
        sendAwareness();
        sendDocumentState();
      })
      .catch((error) => {
        if (!isActive) return;
        isJoined = false;
        updateConnectionState('disconnected');
        console.error('Connection failed: ', error);
      });

    return () => {
      isActive = false;
      const shouldLeave = isJoined;
      isJoined = false;
      window.clearTimeout(awarenessTimer);
      window.clearTimeout(toastTimer);
      awareness.off('update', handleAwarenessUpdate);
      ydoc.off('update', handleDocumentUpdate);
      connection.off('ReceiveChanges', handleReceiveChanges);
      connection.off('PresenceUpdated', handlePresenceUpdated);
      connection.off('UserJoined', handleUserJoined);
      connection.off('UserLeft', handleUserLeft);
      connection.off('ReceiveAwareness', handleReceiveAwareness);
      awareness.setLocalState(null);

      Promise.resolve(startPromise)
        .catch(() => {})
        .finally(() => {
          if (shouldLeave && connection.state === HubConnectionState.Connected) {
            connection.invoke('LeaveDocument', docId)
              .catch((error) => console.error('Unable to leave document: ', error))
              .finally(() => connection.stop().catch(() => {}));
          } else {
            connection.stop().catch(() => {});
          }
        });
    };
  }, [accessTokenFactory, awareness, documentId, user, ydoc]);

  useEffect(() => () => awareness.destroy(), [awareness]);

  const copyDocumentLink = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard access is unavailable in this browser context.');
      }
      await navigator.clipboard.writeText(window.location.href);
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 1800);
    } catch (error) {
      console.error('Unable to copy document link: ', error);
      setCopyState('error');
    }
  };

  const updateSheetCell = (rowIndex, columnIndex, value) => {
    const sheets = [...sheetData.sheets];
    const active = sheets[activeSheet];
    if (!active) return;
    const rows = active.rows.map(row => [...row]);
    while (rows.length <= rowIndex) rows.push([]);
    rows[rowIndex][columnIndex] = value;
    sheets[activeSheet] = { ...active, rows };
    const updated = { ...sheetData, sheets };
    setSheetData(updated);
    sheetContent.set(`file:${fileId}`, JSON.stringify(updated));
  };

  const leaveDocumentRefAction = async () => {
    setLeaveError('');
    setIsLeaving(true);
    try {
      await leaveDocumentRef.current?.();
      navigate('/workspace');
    } catch (error) {
      setLeaveError(error.message || 'Could not leave the document cleanly. Try again.');
      setIsLeaving(false);
    }
  };

  return (
    <main className="editor-page">
      <header className="editor-header">
        <div>
          <button
            className="editor-back-link"
            type="button"
            disabled={isLeaving}
            onClick={leaveDocumentRefAction}
          >
            {isLeaving ? 'Leaving…' : '← Back to Folder'}
          </button>
          <p className="editor-eyebrow">Shared workspace</p>
          <h1>{fileName || `Collaborative Document: ${documentId}`}</h1>
          {fileName && (
            <p className="editor-file-meta">
              <span>{extension || fileName.split('.').at(-1)}</span>
            </p>
          )}
        </div>
        <div className="editor-header-actions">
          <div className="presence-stack" aria-label={`${presenceUsers.length} active collaborators`}>
            {presenceUsers.slice(0, 4).map(person => (
              <span
                className="presence-avatar"
                key={person.connectionId}
                title={person.displayName}
                style={{ '--avatar-color': person.color }}
              >
                {getInitials(person.displayName || 'Collaborator')}
              </span>
            ))}
            {presenceUsers.length > 4 && (
              <span className="presence-avatar presence-avatar--overflow" title={`${presenceUsers.length - 4} more collaborators`}>
                +{presenceUsers.length - 4}
              </span>
            )}
          </div>
          <span className={`connection-status connection-status--${connectionState}`}>
            <span className="connection-status__dot" aria-hidden="true" />
            {connectionState === 'connected'
              ? 'Connected'
              : connectionState === 'connecting'
                ? 'Connecting'
                : connectionState === 'reconnecting'
                  ? 'Reconnecting'
                  : 'Disconnected'}
          </span>
          <button className="copy-link-button" type="button" onClick={copyDocumentLink}>
            {copyState === 'copied' ? 'Copied!' : 'Copy Link'}
          </button>
        </div>
      </header>

      {(connectionState === 'reconnecting' || connectionState === 'disconnected') && (
        <div className={`connection-banner connection-banner--${connectionState}`} role="status">
          {connectionState === 'reconnecting'
            ? 'Connection interrupted. Reconnecting…'
            : 'You are offline. Changes will sync when the connection returns.'}
        </div>
      )}
      {activityToast && <div className="activity-toast" role="status">{activityToast}</div>}

      {copyState === 'error' && (
        <p className="copy-link-error" role="status">
          Could not copy the link. Please copy the URL from your browser.
        </p>
      )}
      {leaveError && <p className="copy-link-error" role="alert">{leaveError}</p>}

      <section className={`editor-card editor-card--${viewMode}`} aria-label="Document editor">
        <div className="editor-toolbar" role="toolbar" aria-label="Text formatting">
          <button
            type="button"
            className={editor?.isActive('bold') ? 'is-active' : ''}
            aria-label="Bold"
            title="Bold (Ctrl+B)"
            aria-pressed={editor?.isActive('bold') ?? false}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <strong>B</strong>
          </button>
          <button
            type="button"
            className={editor?.isActive('italic') ? 'is-active' : ''}
            aria-label="Italic"
            title="Italic (Ctrl+I)"
            aria-pressed={editor?.isActive('italic') ?? false}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <em>I</em>
          </button>
          <button
            type="button"
            className={editor?.isActive('underline') ? 'is-active' : ''}
            title="Underline (Ctrl+U)"
            aria-label="Underline"
            aria-pressed={editor?.isActive('underline') ?? false}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleUnderline().run()}
          >
            <u>U</u>
          </button>
          <button
            type="button"
            className={editor?.isActive('strike') ? 'is-active' : ''}
            title="Strikethrough (Ctrl+Shift+X)"
            aria-label="Strikethrough"
            aria-pressed={editor?.isActive('strike') ?? false}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
          >
            <s>S</s>
          </button>
          <button
            type="button"
            className={editor?.isActive('highlight') ? 'is-active' : ''}
            title="Highlight (Ctrl+Shift+H)"
            aria-label="Highlight"
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleHighlight({ color: '#C6ED58' }).run()}
          >
            <span className="toolbar-highlight-icon">H</span>
          </button>
          <label className="toolbar-color" title="Text color">
            <span aria-hidden="true">A</span>
            <input
              type="color"
              aria-label="Text Color"
              disabled={!editor}
              onChange={event => editor?.chain().focus().setColor(event.target.value).run()}
            />
          </label>
          <span className="toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className={editor?.isActive('heading', { level: 2 }) ? 'is-active' : ''}
            aria-label="Heading"
            aria-pressed={editor?.isActive('heading', { level: 2 }) ?? false}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            H
          </button>
          <button
            type="button"
            className={editor?.isActive('bulletList') ? 'is-active' : ''}
            aria-label="Bullet List"
            aria-pressed={editor?.isActive('bulletList') ?? false}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            - List
          </button>
          <button
            type="button"
            className={editor?.isActive('orderedList') ? 'is-active' : ''}
            title="Ordered list (Ctrl+Shift+7)"
            aria-label="Ordered List"
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          >
            1. List
          </button>
          <button
            type="button"
            className={editor?.isActive('taskList') ? 'is-active' : ''}
            title="Task list (Ctrl+Shift+9)"
            aria-label="Task List"
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleTaskList().run()}
          >
            ☑ Task
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className={editor?.isActive('codeBlock') ? 'is-active' : ''}
            title="Code block (Ctrl+Alt+C)"
            aria-label="Code Block"
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
          >
            {'</>'}
          </button>
          <button
            type="button"
            className={editor?.isActive('blockquote') ? 'is-active' : ''}
            title="Blockquote (Ctrl+Shift+B)"
            aria-label="Blockquote"
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          >
            “ ”
          </button>
          <button
            type="button"
            className={editor?.isActive({ textAlign: 'left' }) ? 'is-active' : ''}
            title="Align left"
            aria-label="Align Left"
            disabled={!editor}
            onClick={() => editor?.chain().focus().setTextAlign('left').run()}
          >
            ⇤
          </button>
          <button
            type="button"
            className={editor?.isActive({ textAlign: 'center' }) ? 'is-active' : ''}
            title="Align center"
            aria-label="Align Center"
            disabled={!editor}
            onClick={() => editor?.chain().focus().setTextAlign('center').run()}
          >
            ≡
          </button>
          <button
            type="button"
            className={editor?.isActive({ textAlign: 'right' }) ? 'is-active' : ''}
            title="Align right"
            aria-label="Align Right"
            disabled={!editor}
            onClick={() => editor?.chain().focus().setTextAlign('right').run()}
          >
            ⇥
          </button>
          <button
            type="button"
            className={editor?.isActive('link') ? 'is-active' : ''}
            title="Insert link (Ctrl+K)"
            aria-label="Link"
            disabled={!editor}
            onClick={() => {
              const currentHref = editor?.getAttributes('link').href || '';
              const href = window.prompt('Enter a link URL', currentHref);
              if (href === null) return;
              if (href.trim()) editor?.chain().focus().setLink({ href: href.trim() }).run();
              else editor?.chain().focus().unsetLink().run();
            }}
          >
            Link
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            aria-label="Undo"
            disabled={!editor || !editor.can().undo()}
            onClick={() => editor?.chain().focus().undo().run()}
          >
            Undo
          </button>
          <button
            type="button"
            aria-label="Redo"
            disabled={!editor || !editor.can().redo()}
            onClick={() => editor?.chain().focus().redo().run()}
          >
            Redo
          </button>
        </div>
        {viewMode === 'doc' && (
          <div className="editor-surface editor-surface--paper" onClick={() => editor?.commands.focus()}>
            <EditorContent editor={editor} />
          </div>
        )}
        {viewMode === 'sheet' && (
          <div className="sheet-workspace">
            <div className="sheet-toolbar">
              <div className="sheet-tabs" role="tablist" aria-label="Workbook sheets">
                {(sheetData.sheets.length ? sheetData.sheets : [{ name: 'Loading…', rows: [] }]).map((sheet, index) => (
                  <button
                    key={`${sheet.name}-${index}`}
                    type="button"
                    role="tab"
                    aria-selected={activeSheet === index}
                    className={activeSheet === index ? 'is-active' : ''}
                    onClick={() => setActiveSheet(index)}
                  >
                    {sheet.name}
                  </button>
                ))}
              </div>
              <button
                className="sheet-notes-toggle"
                type="button"
                aria-pressed={showSheetNotes}
                onClick={() => setShowSheetNotes(value => !value)}
              >
                {showSheetNotes ? 'Hide raw notes' : 'Toggle raw notes'}
              </button>
            </div>
            <div className="spreadsheet-scroll">
              <table className="spreadsheet-grid">
                <thead>
                  <tr>
                    <th className="spreadsheet-row-number" />
                    {Array.from({ length: Math.max(1, ...((sheetData.sheets[activeSheet]?.rows || []).map(row => row.length))) }, (_, index) => (
                      <th key={index}>{columnLabel(index)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(sheetData.sheets[activeSheet]?.rows || []).map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      <th className="spreadsheet-row-number">{rowIndex + 1}</th>
                      {Array.from({ length: Math.max(row.length, 1) }, (_, columnIndex) => (
                        <td key={columnIndex}>
                          <input
                            aria-label={`${columnLabel(columnIndex)}${rowIndex + 1}`}
                            value={row[columnIndex] || ''}
                            onChange={event => updateSheetCell(rowIndex, columnIndex, event.target.value)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                  {sheetData.sheets[activeSheet]?.rows?.length === 0 && (
                    <tr><td className="spreadsheet-empty" colSpan={2}>Loading spreadsheet…</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {showSheetNotes && (
              <div className="sheet-notes">
                <h2>Collaborative raw notes</h2>
                <div className="editor-surface editor-surface--notes" onClick={() => editor?.commands.focus()}>
                  <EditorContent editor={editor} />
                </div>
              </div>
            )}
          </div>
        )}
        {viewMode === 'slides' && (
          <div className="slides-workspace">
            <aside className="slides-sidebar" aria-label="Slide thumbnails">
              <h2>Slides</h2>
              {(slideData.length ? slideData : [{ number: 1, paragraphs: [] }]).map((slide, index) => (
                <button
                  key={slide.number}
                  type="button"
                  className={`slide-thumbnail ${activeSlide === index ? 'is-active' : ''}`}
                  aria-label={`Open slide ${slide.number}`}
                  aria-pressed={activeSlide === index}
                  onClick={() => setActiveSlide(index)}
                >
                  <span className="slide-thumbnail__number">{slide.number}</span>
                  <span className="slide-thumbnail__canvas">
                    <strong>{slide.paragraphs[0] || `Slide ${slide.number}`}</strong>
                    {slide.paragraphs.slice(1, 3).map((paragraph, paragraphIndex) => (
                      <i key={paragraphIndex} title={paragraph} />
                    ))}
                  </span>
                </button>
              ))}
            </aside>
            <div className="slides-main">
              <div className="slide-preview" aria-label={`Slide ${activeSlide + 1} preview`}>
                <span className="slide-preview__eyebrow">{fileName || 'Presentation'}</span>
                {slideData[activeSlide]?.paragraphs.length ? (
                  <>
                    <h2>{slideData[activeSlide].paragraphs[0]}</h2>
                    {slideData[activeSlide].paragraphs.slice(1).map((paragraph, index) => (
                      <p key={index}>{paragraph}</p>
                    ))}
                  </>
                ) : (
                  <>
                    <h2>Slide {activeSlide + 1}</h2>
                    <p>Slide preview is unavailable for this file.</p>
                  </>
                )}
                <div className="slide-preview__rule" />
                <small>Text preview extracted from the presentation. Use the original file for full visual fidelity.</small>
              </div>
              <section className="slide-notes">
                <h2>Collaborative notes</h2>
                <div className="editor-surface editor-surface--notes" onClick={() => editor?.commands.focus()}>
                  <EditorContent editor={editor} />
                </div>
              </section>
            </div>
          </div>
        )}
        <p className="editor-hint">Changes are shared with everyone who has this document link.</p>
      </section>
    </main>
  );
}
// import { Extension } from '@tiptap/core';
// import { Plugin, PluginKey } from '@tiptap/pm/state';
// import { Decoration, DecorationSet } from '@tiptap/pm/view';
// import { useEffect, useMemo, useRef, useState } from 'react';
// import { useEditor, EditorContent } from '@tiptap/react';
// import StarterKit from '@tiptap/starter-kit';
// import * as Y from 'yjs';
// import { HubConnectionBuilder, HubConnectionState } from '@microsoft/signalr';
// import { Collaboration } from '@tiptap/extension-collaboration';
// import {
//   applyAwarenessUpdate,
//   Awareness,
//   encodeAwarenessUpdate,
//   removeAwarenessStates,
// } from 'y-protocols/awareness';
// import './Editor.css';

// const identityNames = [
//   'Alex', 'Avery', 'Casey', 'Jordan', 'Morgan', 'Riley', 'Sam', 'Taylor',
// ];
// const identityColors = [
//   '#6D5BD0', '#168AAD', '#2A9D75', '#D17A36', '#C6537C', '#537ACB',
//   '#7B8D3A', '#B05CB5',
// ];
// const remoteCursorPluginKey = new PluginKey('remoteCursors');

// function bytesToBase64(bytes) {
//   const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
//   let binary = '';
//   const chunkSize = 0x8000;
//   for (let i = 0; i < arr.length; i += chunkSize) {
//     binary += String.fromCharCode(...arr.subarray(i, i + chunkSize));
//   }
//   return btoa(binary);
// }

// function base64ToBytes(base64) {
//   const binary = atob(base64);
//   const bytes = new Uint8Array(binary.length);
//   for (let i = 0; i < binary.length; i += 1) {
//     bytes[i] = binary.charCodeAt(i);
//   }
//   return bytes;
// }

// function getSessionUser() {
//   const storageKey = 'collaborative-editor-user';
//   try {
//     const stored = sessionStorage.getItem(storageKey);
//     if (stored) {
//       const user = JSON.parse(stored);
//       if (user.name && user.color) return user;
//     }

//     const index = Math.floor(Math.random() * identityNames.length);
//     const user = {
//       name: `${identityNames[index]} ${Math.floor(10 + Math.random() * 90)}`,
//       color: identityColors[index],
//     };
//     sessionStorage.setItem(storageKey, JSON.stringify(user));
//     return user;
//   } catch {
//     const index = Math.floor(Math.random() * identityNames.length);
//     return {
//       name: `${identityNames[index]} ${Math.floor(10 + Math.random() * 90)}`,
//       color: identityColors[index],
//     };
//   }
// }

// function getRemoteDecorations(doc, awareness) {
//   const decorations = [];
//   awareness.getStates().forEach((state, clientId) => {
//     if (clientId === awareness.clientID || !state.cursor || !state.user) return;
//     const { anchor, head } = state.cursor;
//     if (!Number.isInteger(anchor) || !Number.isInteger(head)) return;
//     if (anchor < 0 || head < 0 || anchor > doc.content.size || head > doc.content.size) return;

//     const color = /^#[\da-f]{6}$/i.test(state.user.color) ? state.user.color : '#6D5BD0';
//     const from = Math.min(anchor, head);
//     const to = Math.max(anchor, head);
//     if (from !== to) {
//       decorations.push(Decoration.inline(from, to, {
//         class: 'remote-selection',
//         style: `--remote-color: ${color}`,
//       }, { inclusiveStart: false, inclusiveEnd: false }));
//     }

//     decorations.push(Decoration.widget(head, () => {
//       const caret = document.createElement('span');
//       caret.className = 'remote-caret';
//       caret.style.setProperty('--remote-color', color);
//       caret.setAttribute('aria-hidden', 'true');
//       const label = document.createElement('span');
//       label.className = 'remote-caret__label';
//       label.textContent = state.user.name || 'Collaborator';
//       caret.append(label);
//       return caret;
//     }, { key: `remote-caret-${clientId}`, side: 1 }));
//   });
//   return DecorationSet.create(doc, decorations);
// }

// const RemoteCursors = Extension.create({
//   name: 'remoteCursors',

//   addOptions() {
//     return { awareness: null };
//   },

//   addProseMirrorPlugins() {
//     const { awareness } = this.options;
//     if (!awareness) return [];

//     return [new Plugin({
//       key: remoteCursorPluginKey,
//       state: {
//         init: (_, state) => getRemoteDecorations(state.doc, awareness),
//         apply: (transaction, decorations, _oldState, newState) => {
//           if (transaction.docChanged) return decorations.map(transaction.mapping, newState.doc);
//           if (transaction.getMeta(remoteCursorPluginKey)) {
//             return getRemoteDecorations(newState.doc, awareness);
//           }
//           return decorations;
//         },
//       },
//       props: {
//         decorations: state => remoteCursorPluginKey.getState(state),
//       },
//       view: view => {
//         const handleAwarenessChange = () => {
//           view.dispatch(view.state.tr.setMeta(remoteCursorPluginKey, true));
//         };
//         awareness.on('change', handleAwarenessChange);
//         return {
//           destroy: () => awareness.off('change', handleAwarenessChange),
//         };
//       },
//     })];
//   },
// });

// function getInitials(name) {
//   return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
// }

// export default function Editor({ documentId }) {
//   const [connectionStatus, setConnectionStatus] = useState(() => ({
//     documentId,
//     state: 'connecting',
//   }));
//   const [copyState, setCopyState] = useState('idle');
//   const connectionState = connectionStatus.documentId === documentId
//     ? connectionStatus.state
//     : 'connecting';

//   // 1. Initialize Yjs document state locally
//   const [ydoc] = useState(() => new Y.Doc());
//   const [user] = useState(getSessionUser);
//   const [presenceUsers, setPresenceUsers] = useState([]);
//   const [activityToast, setActivityToast] = useState('');
//   const awareness = useMemo(() => new Awareness(ydoc), [ydoc]);
//   const localCursor = useRef({ anchor: 0, head: 0 });

//   // 2. Setup TipTap Editor with Yjs Collaboration extension
//   const editor = useEditor({
//     extensions: [
//       StarterKit.configure({ undoRedo: false }),
//       Collaboration.configure({
//         document: ydoc,
//       }),
//       RemoteCursors.configure({ awareness }),
//     ],
//   });

//   useEffect(() => {
//     awareness.setLocalStateField('user', {
//       name: user.name,
//       color: user.color,
//       connectionId: null,
//     });
//   }, [awareness, user]);

//   useEffect(() => {
//     if (!editor) return undefined;
//     const updateLocalCursor = () => {
//       const { anchor, head } = editor.state.selection;
//       localCursor.current = { anchor, head };
//       awareness.setLocalStateField('cursor', localCursor.current);
//     };
//     editor.on('selectionUpdate', updateLocalCursor);
//     updateLocalCursor();
//     return () => editor.off('selectionUpdate', updateLocalCursor);
//   }, [editor, awareness]);

//   // 3. Connect to .NET SignalR Hub & Sync Yjs Updates
//   useEffect(() => {
//     const docId = String(documentId);
//     const hubUrl = import.meta.env.VITE_SIGNALR_HUB_URL || 'http://localhost:5149/documentHub';
//     const connection = new HubConnectionBuilder()
//       .withUrl(hubUrl)
//       .withAutomaticReconnect()
//       .build();

//     const updateConnectionState = (state) => setConnectionStatus({ documentId, state });
//     let isActive = true;
//     let isJoined = false;
//     let startPromise = null;
//     let awarenessTimer = null;
//     let toastTimer = null;
//     let lastPresence = [];
//     const remoteClientIds = new Map();

//     const showActivity = (message) => {
//       setActivityToast(message);
//       window.clearTimeout(toastTimer);
//       toastTimer = window.setTimeout(() => setActivityToast(''), 2500);
//     };

//     const handleReconnecting = () => {
//       isJoined = false;
//       updateConnectionState('reconnecting');
//     };

//     function syncLocalAwareness() {
//       awareness.setLocalStateField('user', {
//         name: user.name,
//         color: user.color,
//         connectionId: connection.connectionId,
//       });
//       awareness.setLocalStateField('cursor', localCursor.current);
//     }

//     const handleReconnected = () => {
//       updateConnectionState('connected');
//       connection.invoke('JoinDocument', docId, user.name, user.color)
//         .then(() => {
//           if (!isActive) return;
//           isJoined = true;
//           syncLocalAwareness();
//           sendAwareness();
//         })
//         .catch((error) => console.error('Unable to rejoin document: ', error));
//     };

//     const handleClose = () => {
//       isJoined = false;
//       awareness.setLocalState(null);
//       updateConnectionState('disconnected');
//     };

//     const handleReceiveChanges = (payload) => {
//       if (!payload) return;
//       const update = typeof payload === 'string'
//         ? base64ToBytes(payload)
//         : new Uint8Array(payload);
//       if (update.byteLength === 0) return;
//       Y.applyUpdate(ydoc, update, 'remote');
//     };

//     const handlePresenceUpdated = (users) => {
//       const nextPresence = Array.isArray(users) ? users : [];
//       setPresenceUsers(nextPresence);
//       lastPresence = nextPresence;
//     };

//     const handleUserJoined = (collaborator) => {
//       const name = collaborator?.displayName || collaborator?.DisplayName || 'A collaborator';
//       showActivity(`${name} joined`);
//     };

//     const handleUserLeft = (connectionId) => {
//       const departed = lastPresence.find(person => person.connectionId === connectionId);
//       const name = departed?.displayName || 'A collaborator';
//       const clientIds = [];
//       const knownClientId = remoteClientIds.get(connectionId);
//       if (knownClientId !== undefined) clientIds.push(knownClientId);
//       awareness.getStates().forEach((state, clientId) => {
//         if (state.user?.connectionId === connectionId && !clientIds.includes(clientId)) {
//           clientIds.push(clientId);
//         }
//       });
//       remoteClientIds.delete(connectionId);
//       if (clientIds.length > 0) removeAwarenessStates(awareness, clientIds, 'remote');
//       showActivity(`${name} left`);
//     };

//     const handleReceiveAwareness = (connectionId, awarenessBase64) => {
//       try {
//         if (!awarenessBase64) return;
//         const update = base64ToBytes(awarenessBase64);
//         if (update.byteLength === 0) return;
//         applyAwarenessUpdate(awareness, update, 'remote');
//         awareness.getStates().forEach((state, clientId) => {
//           if (state.user?.connectionId === connectionId) {
//             remoteClientIds.set(connectionId, clientId);
//           }
//         });
//       } catch (error) {
//         console.warn('Ignoring malformed awareness frame: ', error);
//       }
//     };

//     const sendAwareness = () => {
//       window.clearTimeout(awarenessTimer);
//       if (!isActive || !isJoined || connection.state !== HubConnectionState.Connected) return;
//       try {
//         const update = encodeAwarenessUpdate(awareness, [ydoc.clientID]);
//         connection.invoke('SendAwareness', docId, bytesToBase64(update))
//           .catch(error => console.error('SendAwareness failed: ', error));
//       } catch (error) {
//         console.warn('Unable to encode awareness update: ', error);
//       }
//     };

//     const handleAwarenessUpdate = ({ origin }) => {
//       if (origin === 'remote' || !isJoined) return;
//       window.clearTimeout(awarenessTimer);
//       awarenessTimer = window.setTimeout(sendAwareness, 80);
//     };

//     const handleDocumentUpdate = (update, origin) => {
//       if (origin === 'remote' || !isJoined) return;
//       if (connection.state !== HubConnectionState.Connected) return;
//       if (!update || update.byteLength === 0) return;
//       const patchBase64 = bytesToBase64(update);
//       connection.invoke('SendChanges', docId, patchBase64)
//         .catch((err) => console.error('SendChanges failed: ', err));
//     };

//     connection.onreconnecting(handleReconnecting);
//     connection.onreconnected(handleReconnected);
//     connection.onclose(handleClose);
//     connection.on('ReceiveChanges', handleReceiveChanges);
//     connection.on('PresenceUpdated', handlePresenceUpdated);
//     connection.on('UserJoined', handleUserJoined);
//     connection.on('UserLeft', handleUserLeft);
//     connection.on('ReceiveAwareness', handleReceiveAwareness);
//     ydoc.on('update', handleDocumentUpdate);
//     awareness.on('update', handleAwarenessUpdate);

//     startPromise = connection.start()
//       .then(() => {
//         if (!isActive) return;
//         updateConnectionState('connected');
//         console.log('Connected to SignalR Hub!');
//         return connection.invoke('JoinDocument', docId);
//       })
//       .then(() => {
//           if (!isActive) return;
//           isJoined = true;
//           syncLocalAwareness();
//           sendAwareness();
//         })
//       .catch((error) => {
//         if (!isActive) return;
//         isJoined = false;
//         updateConnectionState('disconnected');
//         console.error('Connection failed: ', error);
//       });

//     return () => {
//       isActive = false;
//       isJoined = false;
//       window.clearTimeout(awarenessTimer);
//       window.clearTimeout(toastTimer);
//       awareness.off('update', handleAwarenessUpdate);
//       ydoc.off('update', handleDocumentUpdate);
//       connection.off('ReceiveChanges', handleReceiveChanges);
//       connection.off('PresenceUpdated', handlePresenceUpdated);
//       connection.off('UserJoined', handleUserJoined);
//       connection.off('UserLeft', handleUserLeft);
//       connection.off('ReceiveAwareness', handleReceiveAwareness);
//       awareness.setLocalState(null);

//       Promise.resolve(startPromise)
//         .catch(() => {})
//         .finally(() => {
//           if (connection.state === HubConnectionState.Connected) {
//             connection.invoke('LeaveDocument', docId)
//               .catch((error) => console.error('Unable to leave document: ', error))
//               .finally(() => connection.stop().catch(() => {}));
//           } else if (connection.state === HubConnectionState.Reconnecting) {
//             connection.stop().catch(() => {});
//           }
//         });
//     };
//   }, [awareness, documentId, user, ydoc]);

//   useEffect(() => () => awareness.destroy(), [awareness]);

//   const copyDocumentLink = async () => {
//     try {
//       if (!navigator.clipboard?.writeText) {
//         throw new Error('Clipboard access is unavailable in this browser context.');
//       }
//       await navigator.clipboard.writeText(window.location.href);
//       setCopyState('copied');
//       window.setTimeout(() => setCopyState('idle'), 1800);
//     } catch (error) {
//       console.error('Unable to copy document link: ', error);
//       setCopyState('error');
//     }
//   };

//   return (
//     <main className="editor-page">
//       <header className="editor-header">
//         <div>
//           <p className="editor-eyebrow">Shared workspace</p>
//           <h1>Collaborative Document: {documentId}</h1>
//         </div>
//         <div className="editor-header-actions">
//           <div className="presence-stack" aria-label={`${presenceUsers.length} active collaborators`}>
//             {presenceUsers.slice(0, 4).map(person => (
//               <span
//                 className="presence-avatar"
//                 key={person.connectionId}
//                 title={person.displayName}
//                 style={{ '--avatar-color': person.color }}
//               >
//                 {getInitials(person.displayName || 'Collaborator')}
//               </span>
//             ))}
//             {presenceUsers.length > 4 && (
//               <span className="presence-avatar presence-avatar--overflow" title={`${presenceUsers.length - 4} more collaborators`}>
//                 +{presenceUsers.length - 4}
//               </span>
//             )}
//           </div>
//           <span className={`connection-status connection-status--${connectionState}`}>
//             <span className="connection-status__dot" aria-hidden="true" />
//             {connectionState === 'connected'
//               ? 'Connected'
//               : connectionState === 'connecting'
//                 ? 'Connecting'
//                 : connectionState === 'reconnecting'
//                   ? 'Reconnecting'
//                   : 'Disconnected'}
//           </span>
//           <button className="copy-link-button" type="button" onClick={copyDocumentLink}>
//             {copyState === 'copied' ? 'Copied!' : 'Copy Link'}
//           </button>
//         </div>
//       </header>

//       {(connectionState === 'reconnecting' || connectionState === 'disconnected') && (
//         <div className={`connection-banner connection-banner--${connectionState}`} role="status">
//           {connectionState === 'reconnecting'
//             ? 'Connection interrupted. Reconnecting…'
//             : 'You are offline. Changes will sync when the connection returns.'}
//         </div>
//       )}
//       {activityToast && <div className="activity-toast" role="status">{activityToast}</div>}

//       {copyState === 'error' && (
//         <p className="copy-link-error" role="status">
//           Could not copy the link. Please copy the URL from your browser.
//         </p>
//       )}

//       <section className="editor-card" aria-label="Document editor">
//         <div className="editor-toolbar" role="toolbar" aria-label="Text formatting">
//           <button
//             type="button"
//             className={editor?.isActive('bold') ? 'is-active' : ''}
//             aria-label="Bold"
//             title="Bold (Ctrl+B)"
//             aria-pressed={editor?.isActive('bold') ?? false}
//             disabled={!editor}
//             onClick={() => editor?.chain().focus().toggleBold().run()}
//           >
//             <strong>B</strong>
//           </button>
//           <button
//             type="button"
//             className={editor?.isActive('italic') ? 'is-active' : ''}
//             aria-label="Italic"
//             title="Italic (Ctrl+I)"
//             aria-pressed={editor?.isActive('italic') ?? false}
//             disabled={!editor}
//             onClick={() => editor?.chain().focus().toggleItalic().run()}
//           >
//             <em>I</em>
//           </button>
//           <span className="toolbar-divider" aria-hidden="true" />
//           <button
//             type="button"
//             className={editor?.isActive('heading', { level: 2 }) ? 'is-active' : ''}
//             aria-label="Heading"
//             aria-pressed={editor?.isActive('heading', { level: 2 }) ?? false}
//             disabled={!editor}
//             onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
//           >
//             H
//           </button>
//           <button
//             type="button"
//             className={editor?.isActive('bulletList') ? 'is-active' : ''}
//             aria-label="Bullet List"
//             aria-pressed={editor?.isActive('bulletList') ?? false}
//             disabled={!editor}
//             onClick={() => editor?.chain().focus().toggleBulletList().run()}
//           >
//             - List
//           </button>
//           <span className="toolbar-divider" aria-hidden="true" />
//           <button
//             type="button"
//             aria-label="Undo"
//             disabled={!editor || !editor.can().undo()}
//             onClick={() => editor?.chain().focus().undo().run()}
//           >
//             Undo
//           </button>
//           <button
//             type="button"
//             aria-label="Redo"
//             disabled={!editor || !editor.can().redo()}
//             onClick={() => editor?.chain().focus().redo().run()}
//           >
//             Redo
//           </button>
//         </div>
//         <div className="editor-surface" onClick={() => editor?.commands.focus()}>
//           <EditorContent editor={editor} />
//         </div>
//         <p className="editor-hint">Changes are shared with everyone who has this document link.</p>
//       </section>
//     </main>
//   );
// }