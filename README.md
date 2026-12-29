# Collabspace

Collabspace is a React workspace and .NET API for editing shared documents. People in the same document can collaborate in real time, see presence and live cursors, and share file uploads. Users can sign in with an account or try a tab-local guest workspace.

## Project Overview

- Real-time multi-user document editing using Yjs CRDT updates relayed over ASP.NET Core SignalR.
- Collaborator presence, colored cursors, and selections using Yjs Awareness.
- Email/password registration and login with JWTs, plus a local guest mode.
- Folder and individual-file uploads, with a searchable workspace tree.
- Format-adaptive editing and previews for common office and text file types.

## Tech Stack

| Area | Technologies |
| --- | --- |
| Frontend | React 19, Vite 8, React Router 7 |
| Editor and collaboration | TipTap 3, Yjs, `y-protocols/awareness`, `@microsoft/signalr` |
| File parsing and previews | `mammoth` (DOCX import), `xlsx` via the `@e965/xlsx` npm alias (XLSX/CSV), `jszip` (PPTX text preview) |
| Backend | .NET 10 Web API, ASP.NET Core SignalR, Entity Framework Core 10, PostgreSQL via Npgsql, JWT Bearer authentication |
| Theming | Global CSS custom properties in `collaborative-editor-client/src/styles/theme.css`, imported first by `src/main.jsx` |

## Architecture & Real-Time Sync (SignalR + WebSockets + Yjs)

The API maps `DocumentHub` at `/documentHub`. The SignalR client negotiates a transport and prefers WebSockets when available; SignalR can fall back to Server-Sent Events or long polling when WebSockets cannot be used. The frontend enables automatic reconnection and rejoins its document after reconnecting.

| Hub method / event | Purpose |
| --- | --- |
| `JoinDocument(documentId, displayName, color)` | Adds the connection to the document group, registers presence, and broadcasts the active participant list. The display name and color are optional on the server. |
| `LeaveDocument(documentId)` | Removes the connection and broadcasts updated presence to that document group. |
| `SendChanges(documentId, patchBase64)` / `ReceiveChanges` | Relays Base64-encoded Yjs CRDT updates to other connections in the group. |
| `SendAwareness(documentId, awarenessBase64)` / `ReceiveAwareness` | Relays Base64-encoded `y-protocols/awareness` updates for cursors and selections. Awareness is ephemeral and not stored in the database. |
| `PresenceUpdated`, `UserJoined`, `UserLeft` | Keep participant lists and join/leave indicators in sync, including on disconnect. |

`DocumentPresenceTracker` is registered as a singleton and stores the active connection-to-document mapping and collaborator details in memory. It assigns a fallback collaborator color when one is not supplied. Presence is process-local and is cleared when connections leave or the API process stops.

The frontend supplies a SignalR `accessTokenFactory`, which returns the current JWT for signed-in users. ASP.NET Core's JWT handler reads the `access_token` query parameter for `/documentHub`, as used by SignalR transports that cannot send an Authorization header. The API checks ownership or document-level shares on join and on every edit relay; viewers may receive updates and awareness but cannot send document changes. Matching email invitations can grant access when the invited user signs in. Guest-mode `guest-` documents remain ephemeral.

Document shares are stored in PostgreSQL, while presence and awareness remain in memory. Owners can invite email addresses as viewers or editors, change roles, and revoke shares. Invitations link to `/document/{id}`. Configure SMTP with `Email__SmtpHost`, `Email__FromAddress`, and optionally `Email__SmtpPort`, `Email__EnableSsl`, `Email__Username`, and `Email__Password`. When SMTP host/from settings are absent, a logger-backed sender keeps local development running; it records the share but does not send email.

## Key Features

- **Authentication:** `POST /api/auth/register` and `POST /api/auth/login` return a JWT. Guest mode is available for local, tab-only testing.
- **Sharing:** Owners can invite collaborators by email as viewers or editors, inspect the people-with-access list, update roles, and revoke access.
- **Uploads:** Upload folders while preserving relative paths, or upload one or more individual files. The workspace advertises `.docx`, `.xlsx`, `.pptx`, `.csv`, `.md`, and `.txt`.
- **Workspace:** Browse and search a folder/file tree; upload progress and the current upload destination are shown.
- **Format-adaptive editor:**
  - `.docx` and other/default document views use the TipTap rich-text editor; DOCX import uses Mammoth.
  - `.xlsx` and `.csv` use an editable spreadsheet grid with a toggle for collaborative raw notes.
  - `.pptx` shows extracted slide text previews with collaborative notes.
  - Markdown and text files import into the rich-text editor.
- **Rich-text toolbar:** Formatting includes text styles, headings, lists, task lists, alignment, code blocks, blockquotes, links, and undo/redo.

The authenticated document API routes are:

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/api/documents/upload-folder` | Upload files and their relative paths; an optional destination document ID can append files to an owned folder. |
| `POST` | `/api/documents/import-guest` | Save an authenticated user's current guest Yjs state as a workspace document snapshot before sharing. |
| `GET` | `/api/documents` | List the authenticated user's folder and file entries. |
| `GET` | `/api/documents/{id}/content` | Return uploaded-file content to the document owner or a user with a viewer/editor share. |
| `GET` | `/api/documents/{id}/shares` | List the owner and collaborators for document owners/editors. |
| `POST` | `/api/documents/{id}/shares` | Owner-only invite/upsert. JSON body: `{"emails":["person@example.com"],"role":"Editor","personalMessage":"..."}`; role is `Editor` or `Viewer`. |
| `DELETE` | `/api/documents/{id}/shares/{shareId}` | Owner-only access revocation. |

## Project Structure

```text
.
├── api-services/
│   └── CollaborativeEditor.Api/
│       ├── Controllers/             # AuthController, DocumentsController
│       ├── Data/                    # AppDbContext
│       ├── Hubs/DocumentHub.cs      # SignalR document/presence/awareness relay
│       ├── Migrations/              # EF Core schema migrations
│       ├── Models/                  # Users, documents, uploaded-file metadata, shares
│       ├── Properties/launchSettings.json
│       ├── Services/                # Presence, authorization, and email delivery
│       └── Program.cs               # Services, auth, middleware, hub route
└── collaborative-editor-client/
    ├── src/
    │   ├── auth/                    # Auth context and guest workspace state
    │   ├── components/
    │   │   ├── Editor.jsx
    │   │   ├── FolderWorkspace.jsx
    │   │   └── LoginView.jsx
    │   ├── styles/theme.css
    │   ├── App.jsx
    │   └── main.jsx
    ├── package.json
    └── vite.config.js
```

## Local Setup & Running

### Prerequisites

- .NET 10 SDK
- Node.js and npm
- PostgreSQL

### Configure and start the backend

The API reads `ConnectionStrings:DefaultConnection` and `Jwt:Key`, `Jwt:Issuer`, and `Jwt:Audience` from ASP.NET Core configuration. The repository includes `appsettings.json` with these keys; replace local values as appropriate and keep real credentials out of source control. Environment variables can override them, for example `ConnectionStrings__DefaultConnection` and `Jwt__Key`.

The initial EF Core migration is in `api-services/CollaborativeEditor.Api/Migrations`. The API does not apply migrations automatically on startup. From the repository root, apply them after configuring PostgreSQL (install the `dotnet-ef` tool if it is not already available):

```powershell
dotnet ef database update `
  --project api-services/CollaborativeEditor.Api `
  --startup-project api-services/CollaborativeEditor.Api
```

Run the HTTP development profile:

```powershell
dotnet run --project api-services/CollaborativeEditor.Api --launch-profile http
```

The HTTP profile is configured at `http://localhost:5149`. The API also has an HTTPS launch profile at `https://localhost:7024` (and HTTP `5149`). In development, Swagger is available at `/swagger`.

Uploaded files are stored below `api-services/CollaborativeEditor.Api/App_Data/uploads/{documentId}`; their metadata is stored in PostgreSQL.

### Install and start the frontend

In a second terminal:

```powershell
cd collaborative-editor-client
npm ci
npm run dev
```

Vite serves the app at `http://localhost:5173` by default. The client defaults to API base URL `http://localhost:5149` and hub URL `http://localhost:5149/documentHub`. To override these before starting Vite, set `VITE_API_BASE_URL` and/or `VITE_SIGNALR_HUB_URL`.

Useful frontend checks:

```powershell
npm run build
npm run lint
```

## Troubleshooting

- **`AddressInUseException` on port 5149:** Run only one API instance. In PowerShell, identify the listener with `Get-NetTCPConnection -LocalPort 5149 -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess`, then stop that specific API process with `Stop-Process -Id <PID>` before starting another. Avoid stopping a PID until you confirm it is `CollaborativeEditor.Api`.
- **Two-tab collaboration testing:** Sign in to access server-backed uploads and document content, then open the same document link in another tab. Each tab has a session identity for presence. Guest uploads are local to that tab, are cleared on refresh, and are not sent to the server; use guest mode only for local UI testing, not for sharing uploaded content across tabs.
- **SignalR connection failures:** Confirm the API is running at the configured hub URL and that the frontend origin is allowed by the API's development CORS policy (`http://localhost:5173` or `http://127.0.0.1:5173` by default).
