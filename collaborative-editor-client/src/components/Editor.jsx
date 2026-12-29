import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';
import { HubConnectionBuilder, HubConnectionState } from '@microsoft/signalr';
import { Collaboration } from '@tiptap/extension-collaboration';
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
  '#6D5BD0', '#168AAD', '#2A9D75', '#D17A36', '#C6537C', '#537ACB',
  '#7B8D3A', '#B05CB5',
];
const remoteCursorPluginKey = new PluginKey('remoteCursors');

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

function getSessionUser() {
  const storageKey = 'collaborative-editor-user';
  try {
    const stored = sessionStorage.getItem(storageKey);
    if (stored) {
      const user = JSON.parse(stored);
      if (user.name && user.color) return user;
    }

    const index = Math.floor(Math.random() * identityNames.length);
    const user = {
      name: `${identityNames[index]} ${Math.floor(10 + Math.random() * 90)}`,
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

    const color = /^#[\da-f]{6}$/i.test(state.user.color) ? state.user.color : '#6D5BD0';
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

export default function Editor({ documentId }) {
  const [connectionStatus, setConnectionStatus] = useState(() => ({
    documentId,
    state: 'connecting',
  }));
  const [copyState, setCopyState] = useState('idle');
  const connectionState = connectionStatus.documentId === documentId
    ? connectionStatus.state
    : 'connecting';

  // 1. Initialize Yjs document state locally
  const [ydoc] = useState(() => new Y.Doc());
  const [user] = useState(getSessionUser);
  const [presenceUsers, setPresenceUsers] = useState([]);
  const [activityToast, setActivityToast] = useState('');
  const awareness = useMemo(() => new Awareness(ydoc), [ydoc]);
  const localCursor = useRef({ anchor: 0, head: 0 });

  // 2. Setup TipTap Editor with Yjs Collaboration extension
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({
        document: ydoc,
      }),
      RemoteCursors.configure({ awareness }),
    ],
  });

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
      .withUrl(hubUrl)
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
        })
        .catch((error) => console.error('Unable to rejoin document: ', error));
    };

    const handleClose = () => {
      isJoined = false;
      awareness.setLocalState(null);
      updateConnectionState('disconnected');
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
      setPresenceUsers(nextPresence);
      lastPresence = nextPresence;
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
      })
      .catch((error) => {
        if (!isActive) return;
        isJoined = false;
        updateConnectionState('disconnected');
        console.error('Connection failed: ', error);
      });

    return () => {
      isActive = false;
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
          if (connection.state === HubConnectionState.Connected) {
            connection.invoke('LeaveDocument', docId)
              .catch((error) => console.error('Unable to leave document: ', error))
              .finally(() => connection.stop().catch(() => {}));
          } else if (connection.state === HubConnectionState.Reconnecting) {
            connection.stop().catch(() => {});
          }
        });
    };
  }, [awareness, documentId, user, ydoc]);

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

  return (
    <main className="editor-page">
      <header className="editor-header">
        <div>
          <p className="editor-eyebrow">Shared workspace</p>
          <h1>Collaborative Document: {documentId}</h1>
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

      <section className="editor-card" aria-label="Document editor">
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
        <div className="editor-surface" onClick={() => editor?.commands.focus()}>
          <EditorContent editor={editor} />
        </div>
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