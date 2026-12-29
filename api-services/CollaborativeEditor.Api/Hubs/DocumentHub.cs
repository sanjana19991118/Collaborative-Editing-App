using System;
using System.Linq;
using System.Threading.Tasks;
using System.Security.Claims;
using System.IdentityModel.Tokens.Jwt;
using CollaborativeEditor.Api.Services;
using Microsoft.AspNetCore.SignalR;

namespace CollaborativeEditor.Api.Hubs
{
    public class DocumentHub : Hub
    {
        private readonly DocumentPresenceTracker _presenceTracker;
        private readonly DocumentAuthorizationService _authorization;

        public DocumentHub(DocumentPresenceTracker presenceTracker, DocumentAuthorizationService authorization)
        {
            _presenceTracker = presenceTracker;
            _authorization = authorization;
        }

        // Called when a user opens a document
        public async Task<string> JoinDocument(string documentId, string? displayName = null, string? color = null)
        {
            if (string.IsNullOrWhiteSpace(documentId))
                throw new HubException("Document ID is required.");

            var access = await AuthorizeDocumentAsync(documentId, requireEdit: false);
            displayName = string.IsNullOrWhiteSpace(displayName)
                ? Context.User?.FindFirst(JwtRegisteredClaimNames.Name)?.Value
                    ?? Context.User?.FindFirst(ClaimTypes.Name)?.Value
                    ?? Context.User?.Identity?.Name
                : displayName;

            var previousDocumentId = _presenceTracker.GetDocumentIdForConnection(Context.ConnectionId);
            if (previousDocumentId is not null && previousDocumentId != documentId)
            {
                await Groups.RemoveFromGroupAsync(Context.ConnectionId, previousDocumentId);
                var previousPresence = _presenceTracker.RemoveUser(Context.ConnectionId);
                if (previousPresence.DocumentId is not null)
                {
                    await Clients.Group(previousPresence.DocumentId)
                        .SendAsync("UserLeft", Context.ConnectionId);
                    await Clients.Group(previousPresence.DocumentId)
                        .SendAsync("PresenceUpdated", previousPresence.RemainingUsers);
                }
            }

            await Groups.AddToGroupAsync(Context.ConnectionId, documentId);
            var users = _presenceTracker.AddOrUpdateUser(documentId, Context.ConnectionId, displayName, color);
            var collaborator = users.FirstOrDefault(user => user.ConnectionId == Context.ConnectionId);

            if (collaborator is not null)
            {
                await Clients.OthersInGroup(documentId).SendAsync("UserJoined", collaborator);
            }

            await Clients.Group(documentId).SendAsync("PresenceUpdated", users);
            return access.ToString();
        }

        // Called when a user closes/leaves a document
        public async Task LeaveDocument(string documentId)
        {
            if (string.IsNullOrWhiteSpace(documentId))
                return;

            await Groups.RemoveFromGroupAsync(Context.ConnectionId, documentId);
            var presence = _presenceTracker.RemoveUser(Context.ConnectionId);
            if (presence.DocumentId is null)
                return;

            if (presence.DocumentId != documentId)
            {
                await Groups.RemoveFromGroupAsync(Context.ConnectionId, presence.DocumentId);
            }

            await Clients.Group(presence.DocumentId).SendAsync("UserLeft", Context.ConnectionId);
            await Clients.Group(presence.DocumentId).SendAsync("PresenceUpdated", presence.RemainingUsers);
        }

        // Broadcasts real-time CRDT patches as Base64 so JSON binding never fails on byte arrays
        public async Task SendChanges(string documentId, string patchBase64)
        {
            if (string.IsNullOrWhiteSpace(documentId) || string.IsNullOrWhiteSpace(patchBase64))
                return;

            await AuthorizeDocumentAsync(documentId, requireEdit: true);
            EnsureJoinedTo(documentId);

            try
            {
                _ = Convert.FromBase64String(patchBase64);
            }
            catch (FormatException)
            {
                throw new HubException("Patch data must be valid Base64.");
            }

            await Clients.OthersInGroup(documentId).SendAsync("ReceiveChanges", patchBase64);
        }

        public async Task SendAwareness(string documentId, string awarenessBase64)
        {
            if (string.IsNullOrWhiteSpace(documentId) || string.IsNullOrWhiteSpace(awarenessBase64))
                throw new HubException("Document ID and awareness data are required.");

            await AuthorizeDocumentAsync(documentId, requireEdit: false);
            EnsureJoinedTo(documentId);

            try
            {
                _ = Convert.FromBase64String(awarenessBase64);
            }
            catch (FormatException)
            {
                throw new HubException("Awareness data must be valid Base64.");
            }

            await Clients.OthersInGroup(documentId)
                .SendAsync("ReceiveAwareness", Context.ConnectionId, awarenessBase64);
        }

        public override async Task OnDisconnectedAsync(Exception? exception)
        {
            try
            {
                var presence = _presenceTracker.RemoveUser(Context.ConnectionId);
                if (presence.DocumentId is not null)
                {
                    await Clients.Group(presence.DocumentId)
                        .SendAsync("UserLeft", Context.ConnectionId);
                    await Clients.Group(presence.DocumentId)
                        .SendAsync("PresenceUpdated", presence.RemainingUsers);
                }
            }
            finally
            {
                await base.OnDisconnectedAsync(exception);
            }
        }

        private async Task<DocumentAccessLevel> AuthorizeDocumentAsync(string documentId, bool requireEdit)
        {
            if (documentId.StartsWith("guest-", StringComparison.Ordinal))
                return DocumentAccessLevel.Editor;
            if (Context.User?.Identity?.IsAuthenticated != true)
                throw new HubException("Sign in to access saved documents.");
            if (!int.TryParse(documentId, out var id))
                throw new HubException("Document was not found or access was denied.");
            var access = await _authorization.GetAccessAsync(id, Context.User ?? new ClaimsPrincipal(), Context.ConnectionAborted);
            var allowed = requireEdit
                ? access is DocumentAccessLevel.Owner or DocumentAccessLevel.Editor
                : access is DocumentAccessLevel.Owner or DocumentAccessLevel.Editor or DocumentAccessLevel.Viewer;
            if (!allowed)
                throw new HubException(requireEdit ? "You do not have permission to edit this document." : "Document was not found or access was denied.");
            return access;
        }

        private void EnsureJoinedTo(string documentId)
        {
            if (_presenceTracker.GetDocumentIdForConnection(Context.ConnectionId) != documentId)
                throw new HubException("Join the document before sending updates.");
        }
    }
}
// using System;
// using System.Linq;
// using System.Threading.Tasks;
// using CollaborativeEditor.Api.Services;
// using Microsoft.AspNetCore.SignalR;

// namespace CollaborativeEditor.Api.Hubs
// {
//     public class DocumentHub : Hub
//     {
//         private readonly DocumentPresenceTracker _presenceTracker;

//         public DocumentHub(DocumentPresenceTracker presenceTracker)
//         {
//             _presenceTracker = presenceTracker;
//         }

//         // Called when a user opens a document
//         public async Task JoinDocument(string documentId, string? displayName = null, string? color = null)
//         {
//             if (string.IsNullOrWhiteSpace(documentId))
//                 throw new HubException("Document ID is required.");

//             var previousDocumentId = _presenceTracker.GetDocumentIdForConnection(Context.ConnectionId);
//             if (previousDocumentId is not null && previousDocumentId != documentId)
//             {
//                 await Groups.RemoveFromGroupAsync(Context.ConnectionId, previousDocumentId);
//                 var previousPresence = _presenceTracker.RemoveUser(Context.ConnectionId);
//                 if (previousPresence.DocumentId is not null)
//                 {
//                     await Clients.Group(previousPresence.DocumentId)
//                         .SendAsync("UserLeft", Context.ConnectionId);
//                     await Clients.Group(previousPresence.DocumentId)
//                         .SendAsync("PresenceUpdated", previousPresence.RemainingUsers);
//                 }
//             }

//             await Groups.AddToGroupAsync(Context.ConnectionId, documentId);
//             var users = _presenceTracker.AddOrUpdateUser(documentId, Context.ConnectionId, displayName, color);
//             var collaborator = users.FirstOrDefault(user => user.ConnectionId == Context.ConnectionId);

//             if (collaborator is not null)
//             {
//                 await Clients.OthersInGroup(documentId).SendAsync("UserJoined", collaborator);
//             }

//             await Clients.Group(documentId).SendAsync("PresenceUpdated", users);
//         }

//         // Called when a user closes/leaves a document
//         public async Task LeaveDocument(string documentId)
//         {
//             if (string.IsNullOrWhiteSpace(documentId))
//                 return;

//             await Groups.RemoveFromGroupAsync(Context.ConnectionId, documentId);
//             var presence = _presenceTracker.RemoveUser(Context.ConnectionId);
//             if (presence.DocumentId is null)
//                 return;

//             if (presence.DocumentId != documentId)
//             {
//                 await Groups.RemoveFromGroupAsync(Context.ConnectionId, presence.DocumentId);
//             }

//             await Clients.Group(presence.DocumentId).SendAsync("UserLeft", Context.ConnectionId);
//             await Clients.Group(presence.DocumentId).SendAsync("PresenceUpdated", presence.RemainingUsers);
//         }

//         // Broadcasts real-time CRDT patches as Base64 so JSON binding never fails on byte arrays
//         public async Task SendChanges(string documentId, string patchBase64)
//         {
//             if (string.IsNullOrWhiteSpace(documentId) || string.IsNullOrWhiteSpace(patchBase64))
//                 return;

//             try
//             {
//                 _ = Convert.FromBase64String(patchBase64);
//             }
//             catch (FormatException)
//             {
//                 throw new HubException("Patch data must be valid Base64.");
//             }

//             await Clients.OthersInGroup(documentId).SendAsync("ReceiveChanges", patchBase64);
//         }

//         public async Task SendAwareness(string documentId, string awarenessBase64)
//         {
//             if (string.IsNullOrWhiteSpace(documentId) || string.IsNullOrWhiteSpace(awarenessBase64))
//                 throw new HubException("Document ID and awareness data are required.");

//             try
//             {
//                 _ = Convert.FromBase64String(awarenessBase64);
//             }
//             catch (FormatException)
//             {
//                 throw new HubException("Awareness data must be valid Base64.");
//             }

//             await Clients.OthersInGroup(documentId)
//                 .SendAsync("ReceiveAwareness", Context.ConnectionId, awarenessBase64);
//         }

//         public override async Task OnDisconnectedAsync(Exception? exception)
//         {
//             try
//             {
//                 var presence = _presenceTracker.RemoveUser(Context.ConnectionId);
//                 if (presence.DocumentId is not null)
//                 {
//                     await Clients.Group(presence.DocumentId)
//                         .SendAsync("UserLeft", Context.ConnectionId);
//                     await Clients.Group(presence.DocumentId)
//                         .SendAsync("PresenceUpdated", presence.RemainingUsers);
//                 }
//             }
//             finally
//             {
//                 await base.OnDisconnectedAsync(exception);
//             }
//         }
//     }
// }