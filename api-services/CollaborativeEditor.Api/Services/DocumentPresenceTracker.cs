using System.Collections.Concurrent;

namespace CollaborativeEditor.Api.Services;

public sealed record DocumentCollaborator(
    string ConnectionId,
    string DisplayName,
    string Color,
    DateTimeOffset JoinedAt);

public sealed class DocumentPresenceTracker
{
    private static readonly string[] DefaultColors =
    [
        "#D33243",
        "#E07C8E",
        "#A9BF53",
        "#718804",
        "#3B9890",
        "#A0D8CD"
    ];

    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, DocumentCollaborator>> _documents = new();
    private readonly ConcurrentDictionary<string, string> _connectionDocuments = new();
    private readonly object _sync = new();

    public IReadOnlyCollection<DocumentCollaborator> AddOrUpdateUser(
        string documentId,
        string connectionId,
        string? displayName,
        string? color)
    {
        lock (_sync)
        {
            if (_connectionDocuments.TryGetValue(connectionId, out var previousDocumentId)
                && previousDocumentId != documentId)
            {
                RemoveUserFromDocument(previousDocumentId, connectionId);
            }

            var collaborators = _documents.GetOrAdd(
                documentId,
                _ => new ConcurrentDictionary<string, DocumentCollaborator>());
            var candidate = new DocumentCollaborator(
                connectionId,
                string.IsNullOrWhiteSpace(displayName) ? $"Guest {connectionId[..Math.Min(6, connectionId.Length)]}" : displayName.Trim(),
                IsValidColor(color) ? color! : GetDefaultColor(connectionId),
                DateTimeOffset.UtcNow);
            collaborators.AddOrUpdate(
                connectionId,
                candidate,
                (_, existing) => candidate with { JoinedAt = existing.JoinedAt });
            _connectionDocuments[connectionId] = documentId;

            return Snapshot(collaborators);
        }
    }

    public (string? DocumentId, DocumentCollaborator? RemovedUser, IReadOnlyCollection<DocumentCollaborator> RemainingUsers)
        RemoveUser(string connectionId)
    {
        lock (_sync)
        {
            if (!_connectionDocuments.TryRemove(connectionId, out var documentId))
            {
                return (null, null, Array.Empty<DocumentCollaborator>());
            }

            var (removedUser, remainingUsers) = RemoveUserFromDocument(documentId, connectionId);
            return (documentId, removedUser, remainingUsers);
        }
    }

    public IReadOnlyCollection<DocumentCollaborator> GetActiveUsers(string documentId)
    {
        lock (_sync)
        {
            return _documents.TryGetValue(documentId, out var collaborators)
                ? Snapshot(collaborators)
                : Array.Empty<DocumentCollaborator>();
        }
    }

    public string? GetDocumentIdForConnection(string connectionId)
    {
        lock (_sync)
        {
            return _connectionDocuments.TryGetValue(connectionId, out var documentId)
                ? documentId
                : null;
        }
    }

    private (DocumentCollaborator? RemovedUser, IReadOnlyCollection<DocumentCollaborator> RemainingUsers)
        RemoveUserFromDocument(string documentId, string connectionId)
    {
        if (!_documents.TryGetValue(documentId, out var collaborators))
        {
            return (null, Array.Empty<DocumentCollaborator>());
        }

        collaborators.TryRemove(connectionId, out var removedUser);
        var remainingUsers = Snapshot(collaborators);
        if (remainingUsers.Count == 0)
        {
            _documents.TryRemove(documentId, out _);
        }

        return (removedUser, remainingUsers);
    }

    private static IReadOnlyCollection<DocumentCollaborator> Snapshot(
        ConcurrentDictionary<string, DocumentCollaborator> collaborators) =>
        collaborators.Values.ToArray();

    private static bool IsValidColor(string? color) =>
        color is { Length: 7 }
        && color[0] == '#'
        && color.AsSpan(1).ToString().All(Uri.IsHexDigit);

    private static string GetDefaultColor(string connectionId)
    {
        var index = (int)((uint)connectionId.GetHashCode() % (uint)DefaultColors.Length);
        return DefaultColors[index];
    }
}
// using System.Collections.Concurrent;

// namespace CollaborativeEditor.Api.Services;

// public sealed record DocumentCollaborator(
//     string ConnectionId,
//     string DisplayName,
//     string Color,
//     DateTimeOffset JoinedAt);

// public sealed class DocumentPresenceTracker
// {
//     private static readonly string[] DefaultColors =
//     [
//         "#4F46E5",
//         "#0891B2",
//         "#059669",
//         "#D97706",
//         "#DB2777",
//         "#7C3AED"
//     ];

//     private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, DocumentCollaborator>> _documents = new();
//     private readonly ConcurrentDictionary<string, string> _connectionDocuments = new();
//     private readonly object _sync = new();

//     public IReadOnlyCollection<DocumentCollaborator> AddOrUpdateUser(
//         string documentId,
//         string connectionId,
//         string? displayName,
//         string? color)
//     {
//         lock (_sync)
//         {
//             if (_connectionDocuments.TryGetValue(connectionId, out var previousDocumentId)
//                 && previousDocumentId != documentId)
//             {
//                 RemoveUserFromDocument(previousDocumentId, connectionId);
//             }

//             var collaborators = _documents.GetOrAdd(
//                 documentId,
//                 _ => new ConcurrentDictionary<string, DocumentCollaborator>());
//             var candidate = new DocumentCollaborator(
//                 connectionId,
//                 string.IsNullOrWhiteSpace(displayName) ? $"Guest {connectionId[..Math.Min(6, connectionId.Length)]}" : displayName.Trim(),
//                 IsValidColor(color) ? color! : GetDefaultColor(connectionId),
//                 DateTimeOffset.UtcNow);
//             collaborators.AddOrUpdate(
//                 connectionId,
//                 candidate,
//                 (_, existing) => candidate with { JoinedAt = existing.JoinedAt });
//             _connectionDocuments[connectionId] = documentId;

//             return Snapshot(collaborators);
//         }
//     }

//     public (string? DocumentId, DocumentCollaborator? RemovedUser, IReadOnlyCollection<DocumentCollaborator> RemainingUsers)
//         RemoveUser(string connectionId)
//     {
//         lock (_sync)
//         {
//             if (!_connectionDocuments.TryRemove(connectionId, out var documentId))
//             {
//                 return (null, null, Array.Empty<DocumentCollaborator>());
//             }

//             var (removedUser, remainingUsers) = RemoveUserFromDocument(documentId, connectionId);
//             return (documentId, removedUser, remainingUsers);
//         }
//     }

//     public IReadOnlyCollection<DocumentCollaborator> GetActiveUsers(string documentId)
//     {
//         lock (_sync)
//         {
//             return _documents.TryGetValue(documentId, out var collaborators)
//                 ? Snapshot(collaborators)
//                 : Array.Empty<DocumentCollaborator>();
//         }
//     }

//     public string? GetDocumentIdForConnection(string connectionId)
//     {
//         lock (_sync)
//         {
//             return _connectionDocuments.TryGetValue(connectionId, out var documentId)
//                 ? documentId
//                 : null;
//         }
//     }

//     private (DocumentCollaborator? RemovedUser, IReadOnlyCollection<DocumentCollaborator> RemainingUsers)
//         RemoveUserFromDocument(string documentId, string connectionId)
//     {
//         if (!_documents.TryGetValue(documentId, out var collaborators))
//         {
//             return (null, Array.Empty<DocumentCollaborator>());
//         }

//         collaborators.TryRemove(connectionId, out var removedUser);
//         var remainingUsers = Snapshot(collaborators);
//         if (remainingUsers.Count == 0)
//         {
//             _documents.TryRemove(documentId, out _);
//         }

//         return (removedUser, remainingUsers);
//     }

//     private static IReadOnlyCollection<DocumentCollaborator> Snapshot(
//         ConcurrentDictionary<string, DocumentCollaborator> collaborators) =>
//         collaborators.Values.ToArray();

//     private static bool IsValidColor(string? color) =>
//         color is { Length: 7 }
//         && color[0] == '#'
//         && color.AsSpan(1).ToString().All(Uri.IsHexDigit);

//     private static string GetDefaultColor(string connectionId)
//     {
//         var index = (int)((uint)connectionId.GetHashCode() % (uint)DefaultColors.Length);
//         return DefaultColors[index];
//     }
// }
