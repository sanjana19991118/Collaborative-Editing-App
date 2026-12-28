using Microsoft.AspNetCore.SignalR;
using System;
using System.Threading.Tasks;

namespace CollaborativeEditor.Api.Hubs
{
    public class DocumentHub : Hub
    {
        // Called when a user opens a document
        public async Task JoinDocument(string documentId)
        {
            if (string.IsNullOrWhiteSpace(documentId))
                throw new HubException("Document ID is required.");

            await Groups.AddToGroupAsync(Context.ConnectionId, documentId);
            await Clients.OthersInGroup(documentId).SendAsync("UserJoined", Context.ConnectionId);
        }

        // Called when a user closes/leaves a document
        public async Task LeaveDocument(string documentId)
        {
            if (string.IsNullOrWhiteSpace(documentId))
                return;

            await Groups.RemoveFromGroupAsync(Context.ConnectionId, documentId);
            await Clients.OthersInGroup(documentId).SendAsync("UserLeft", Context.ConnectionId);
        }

        // Broadcasts real-time CRDT patches as Base64 so JSON binding never fails on byte arrays
        public async Task SendChanges(string documentId, string patchBase64)
        {
            if (string.IsNullOrWhiteSpace(documentId) || string.IsNullOrWhiteSpace(patchBase64))
                return;

            // Validate Base64 before broadcasting to prevent malformed frames
            _ = Convert.FromBase64String(patchBase64);

            await Clients.OthersInGroup(documentId).SendAsync("ReceiveChanges", patchBase64);
        }
    }
}