import React, { useState } from 'react';
import { BrowserRouter as Router, Routes, Route, useNavigate, useParams } from 'react-router-dom';
import Editor from './components/Editor';

// 1. Home / Document Selector Page
function Home() {
  const [docId, setDocId] = useState('');
  const navigate = useNavigate();

  const handleJoin = (e) => {
    e.preventDefault();
    if (docId.trim()) {
      navigate(`/document/${docId}`);
    }
  };

  return (
    <div style={{ textAlign: 'center', marginTop: '100px', fontFamily: 'sans-serif' }}>
      <h1>Collaborative Editor</h1>
      <p>Enter a Document ID to start editing with others in real-time:</p>
      <form onSubmit={handleJoin} style={{ marginTop: '20px' }}>
        <input
          type="text"
          placeholder="e.g., 1, project-proposal, etc."
          value={docId}
          onChange={(e) => setDocId(e.target.value)}
          style={{ padding: '10px', width: '250px', marginRight: '10px', fontSize: '16px' }}
        />
        <button type="submit" style={{ padding: '10px 20px', fontSize: '16px', cursor: 'pointer' }}>
          Open Document
        </button>
      </form>
    </div>
  );
}

// 2. Workspace Wrapper to extract URL parameter
function DocumentWorkspace() {
  const { id } = useParams();
  return <Editor documentId={id} />;
}

// 3. Main Router Setup
export default function App() {
  return (
    <Router>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/document/:id" element={<DocumentWorkspace />} />
      </Routes>
    </Router>
  );
}