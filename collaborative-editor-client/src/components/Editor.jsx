import React, { useEffect, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';
import { HubConnectionBuilder } from '@microsoft/signalr';
import Collaboration from '@tiptap/extension-collaboration';

export default function Editor({ documentId }) {
  const [connection, setConnection] = useState(null);

  // 1. Initialize Yjs document state locally
  const [ydoc] = useState(() => new Y.Doc());

  // 2. Setup TipTap Editor with Yjs Collaboration extension
  const editor = useEditor({
    extensions: [
      StarterKit,
      Collaboration.configure({
        document: ydoc,
      }),
    ],
  });

  // 3. Connect to .NET SignalR Hub & Sync Yjs Updates
  useEffect(() => {
    const newConnection = new HubConnectionBuilder()
      .withUrl("https://localhost:5001/documentHub") // Update with your backend URL
      .withAutomaticReconnect()
      .build();

    setConnection(newConnection);
  }, []);

  useEffect(() => {
    if (connection) {
      connection.start()
        .then(() => {
          console.log("Connected to SignalR Hub!");
          connection.invoke("JoinDocument", documentId);

          // Listen for incoming changes from other users
          connection.on("ReceiveChanges", (updateBytes) => {
            const update = new Uint8Array(updateBytes);
            Y.applyUpdate(ydoc, update);
          });
        })
        .catch(e => console.log("Connection failed: ", e));

      // Broadcast local Yjs changes to the .NET backend via SignalR
      ydoc.on('update', (update) => {
        connection.invoke("SendChanges", documentId, update)
          .catch(err => console.error(err));
      });

      return () => {
        connection.invoke("LeaveDocument", documentId);
        connection.stop();
      };
    }
  }, [connection, documentId, ydoc]);

  return (
    <div className="editor-container" style={{ padding: '20px', maxWidth: '800px', margin: 'auto' }}>
      <h2>Collaborative Document: {documentId}</h2>
      <div className="border border-gray-300 p-4 min-h-[400px] bg-white shadow-sm rounded">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}