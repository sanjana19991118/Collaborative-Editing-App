using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using CollaborativeEditor.Api.Data;
using Microsoft.EntityFrameworkCore;

namespace CollaborativeEditor.Api.Services;

public enum DocumentAccessLevel
{
    None,
    Viewer,
    Editor,
    Owner
}

public sealed class DocumentAuthorizationService
{
    private readonly AppDbContext _context;

    public DocumentAuthorizationService(AppDbContext context) => _context = context;

    public static int? GetUserId(ClaimsPrincipal principal)
    {
        var subject = principal.FindFirstValue(JwtRegisteredClaimNames.Sub)
            ?? principal.FindFirstValue(ClaimTypes.NameIdentifier);
        return int.TryParse(subject, out var id) ? id : null;
    }

    public async Task<DocumentAccessLevel> GetAccessAsync(
        int documentId,
        ClaimsPrincipal principal,
        CancellationToken cancellationToken = default)
    {
        var ownerId = await _context.Documents.AsNoTracking()
            .Where(document => document.Id == documentId)
            .Select(document => (int?)document.OwnerId)
            .FirstOrDefaultAsync(cancellationToken);
        if (ownerId is null) return DocumentAccessLevel.None;

        var userId = GetUserId(principal);
        if (userId == ownerId) return DocumentAccessLevel.Owner;
        var email = principal.FindFirstValue(JwtRegisteredClaimNames.Email)
            ?? principal.FindFirstValue(ClaimTypes.Email);
        if (string.IsNullOrWhiteSpace(email)) return DocumentAccessLevel.None;
        var normalizedEmail = email.Trim().ToLowerInvariant();

        var share = await _context.DocumentShares.FirstOrDefaultAsync(item =>
            item.DocumentId == documentId
            && (item.InvitedEmail == normalizedEmail
                || (userId.HasValue && item.InvitedUserId == userId.Value)), cancellationToken);
        if (share is null) return DocumentAccessLevel.None;

        if (userId.HasValue && share.InvitedUserId is null)
            share.InvitedUserId = userId.Value;
        if (userId.HasValue && share.AcceptedAt is null)
            share.AcceptedAt = DateTime.UtcNow;
        if (userId.HasValue)
            await _context.SaveChangesAsync(cancellationToken);

        return share.Role == DocumentShareRole.Editor
            ? DocumentAccessLevel.Editor
            : DocumentAccessLevel.Viewer;
    }
}
