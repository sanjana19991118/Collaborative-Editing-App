import { useEffect, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';
import { HubConnectionBuilder, HubConnectionState } from '@microsoft/signalr';
import { Collaboration } from '@tiptap/extension-collaboration';
import './Editor.css';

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

  // 2. Setup TipTap Editor with Yjs Collaboration extension
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({
        document: ydoc,
      }),
    ],
  });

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

    const handleReconnecting = () => {
      isJoined = false;
      updateConnectionState('connecting');
    };

    const handleReconnected = () => {
      updateConnectionState('connected');
      connection.invoke('JoinDocument', docId)
        .then(() => {
          if (isActive) isJoined = true;
        })
        .catch((error) => console.error('Unable to rejoin document: ', error));
    };

    const handleClose = () => {
      isJoined = false;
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
    ydoc.on('update', handleDocumentUpdate);

    startPromise = connection.start()
      .then(() => {
        if (!isActive) return;
        updateConnectionState('connected');
        console.log('Connected to SignalR Hub!');
        return connection.invoke('JoinDocument', docId);
      })
      .then(() => {
        if (isActive) isJoined = true;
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
      ydoc.off('update', handleDocumentUpdate);
      connection.off('ReceiveChanges', handleReceiveChanges);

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
  }, [documentId, ydoc]);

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
          <span className={`connection-status connection-status--${connectionState}`}>
            <span className="connection-status__dot" aria-hidden="true" />
            {connectionState === 'connected'
              ? 'Connected'
              : connectionState === 'connecting'
                ? 'Connecting'
                : 'Disconnected'}
          </span>
          <button className="copy-link-button" type="button" onClick={copyDocumentLink}>
            {copyState === 'copied' ? 'Copied!' : 'Copy Link'}
          </button>
        </div>
      </header>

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