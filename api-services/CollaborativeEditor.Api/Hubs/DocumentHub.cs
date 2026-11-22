using Microsoft.AspNetCore.SignalR;
using System.Threading.Tasks;

namespace CollaborativeEditor.Api.Hubs
{
    public class DocumentHub : Hub
    {
        // Called when a user opens a document
        public async Task JoinDocument(string documentId)
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, documentId);
            await Clients.OthersInGroup(documentId).SendAsync("UserJoined", Context.ConnectionId);
        }

        // Called when a user closes/leaves a document
        public async Task LeaveDocument(string documentId)
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, documentId);
            await Clients.OthersInGroup(documentId).SendAsync("UserLeft", Context.ConnectionId);
        }

        // Broadcasts real-time CRDT patches/binary state updates to other collaborators
        public async Task SendChanges(string documentId, byte[] patch)
        {
            await Clients.OthersInGroup(documentId).SendAsync("ReceiveChanges", patch);
        }
    }
}