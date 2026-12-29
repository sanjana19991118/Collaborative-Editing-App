using System.ComponentModel.DataAnnotations;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using CollaborativeEditor.Api.Data;
using CollaborativeEditor.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.EntityFrameworkCore;

namespace CollaborativeEditor.Api.Controllers;

[Route("api/documents")]
[ApiController]
[Authorize]
public sealed class DocumentsController : ControllerBase
{
    private readonly AppDbContext _context;
    private readonly IWebHostEnvironment _environment;
    private readonly ILogger<DocumentsController> _logger;
    private readonly DocumentAuthorizationService _authorization;
    private readonly IEmailSender _emailSender;
    private readonly IConfiguration _configuration;
    private readonly FileExtensionContentTypeProvider _contentTypes = new();

    public DocumentsController(
        AppDbContext context,
        IWebHostEnvironment environment,
        ILogger<DocumentsController> logger,
        DocumentAuthorizationService authorization,
        IEmailSender emailSender,
        IConfiguration configuration)
    {
        _context = context;
        _environment = environment;
        _logger = logger;
        _authorization = authorization;
        _emailSender = emailSender;
        _configuration = configuration;
    }

    [HttpPost("import-guest")]
    [RequestSizeLimit(6_000_000)]
    public async Task<IActionResult> ImportGuestDocument(
        [FromBody] ImportGuestDocumentRequest request,
        CancellationToken cancellationToken)
    {
        var ownerId = GetAuthenticatedUserId();
        if (ownerId is null) return Unauthorized();
        if (string.IsNullOrWhiteSpace(request.Title) || request.Title.Trim().Length > 255)
            return BadRequest(new { message = "Document title must be between 1 and 255 characters." });
        if (request.StateBase64.Length > 5_600_000)
            return BadRequest(new { message = "Document state must be 4 MB or smaller." });

        byte[] state;
        try { state = Convert.FromBase64String(request.StateBase64); }
        catch (FormatException) { return BadRequest(new { message = "Document state must be valid Base64." }); }
        if (state.Length > 4_000_000)
            return BadRequest(new { message = "Document state must be 4 MB or smaller." });

        var document = new Document { Title = request.Title.Trim(), OwnerId = ownerId.Value };
        var createdPaths = new List<string>();
        await using var transaction = await _context.Database.BeginTransactionAsync(cancellationToken);
        try
        {
            _context.Documents.Add(document);
            await _context.SaveChangesAsync(cancellationToken);
            const string name = "Document snapshot.json";
            var snapshot = System.Text.Json.JsonSerializer.Serialize(new { version = 1, stateBase64 = request.StateBase64 });
            var directory = GetDocumentDirectory(document.Id);
            Directory.CreateDirectory(directory);
            var path = GetSafeFilePath(directory, name);
            createdPaths.Add(path);
            await System.IO.File.WriteAllTextAsync(path, snapshot, System.Text.Encoding.UTF8, cancellationToken);
            var file = new UploadedFile
            {
                Name = name,
                RelativePath = name,
                Extension = ".json",
                SizeBytes = new System.Text.UTF8Encoding(false).GetByteCount(snapshot),
                OwnerId = ownerId.Value,
                DocumentId = document.Id
            };
            _context.UploadedFiles.Add(file);
            await _context.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return CreatedAtAction(nameof(GetContent), new { id = file.Id }, new
            {
                documentId = document.Id,
                fileId = file.Id,
                name = document.Title,
                fileName = file.Name,
                extension = file.Extension
            });
        }
        catch
        {
            foreach (var path in createdPaths)
            {
                try { if (System.IO.File.Exists(path)) System.IO.File.Delete(path); }
                catch (IOException cleanupError) { _logger.LogError(cleanupError, "Failed to clean up guest snapshot {Path}.", path); }
                catch (UnauthorizedAccessException cleanupError) { _logger.LogError(cleanupError, "Access denied cleaning up guest snapshot {Path}.", path); }
            }
            await transaction.RollbackAsync(CancellationToken.None);
            throw;
        }
    }

    [HttpPost("upload-folder")]
    [RequestSizeLimit(524_288_000)]
    public async Task<IActionResult> UploadFolder(
        [FromForm] UploadFolderRequest request,
        CancellationToken cancellationToken)
    {
        var ownerId = GetAuthenticatedUserId();
        if (ownerId is null)
        {
            return Unauthorized();
        }

        if (request.Files.Count == 0)
        {
            return BadRequest(new { message = "At least one file is required." });
        }

        if (request.RelativePaths.Count != request.Files.Count)
        {
            return BadRequest(new { message = "Provide one relative path for every uploaded file." });
        }

        var normalizedPaths = new List<string>(request.Files.Count);
        var uniquePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < request.Files.Count; i++)
        {
            if (!TryNormalizeRelativePath(request.RelativePaths[i], out var relativePath))
            {
                return BadRequest(new { message = $"Invalid relative path at file index {i}." });
            }

            if (!uniquePaths.Add(relativePath))
            {
                return BadRequest(new { message = $"Duplicate relative path: {relativePath}" });
            }

            normalizedPaths.Add(relativePath);
        }

        var isNewDocument = request.DocumentId is null;
        Document document;
        if (request.DocumentId is int documentId)
        {
            var access = await _authorization.GetAccessAsync(documentId, User, cancellationToken);
            if (access is not (DocumentAccessLevel.Owner or DocumentAccessLevel.Editor))
                return NotFound(new { message = "The upload destination folder was not found." });

            var existingDocument = await _context.Documents
                .AsNoTracking()
                .FirstOrDefaultAsync(item => item.Id == documentId, cancellationToken);
            if (existingDocument is null)
            {
                return NotFound(new { message = "The upload destination folder was not found." });
            }

            var existingPaths = await _context.UploadedFiles
                .AsNoTracking()
                .Where(file => file.DocumentId == documentId)
                .Select(file => file.RelativePath)
                .ToListAsync(cancellationToken);
            var existingPathSet = new HashSet<string>(existingPaths, StringComparer.OrdinalIgnoreCase);
            if (normalizedPaths.Any(existingPathSet.Contains))
            {
                return Conflict(new { message = "A file with the same path already exists in the destination folder." });
            }

            var existingDirectory = GetDocumentDirectory(documentId);
            if (normalizedPaths.Any(path => System.IO.File.Exists(GetSafeFilePath(existingDirectory, path))))
            {
                return Conflict(new { message = "A file with the same path already exists in the destination folder." });
            }

            document = existingDocument;
        }
        else
        {
            var folderName = string.IsNullOrWhiteSpace(request.FolderName)
                ? GetFolderName(normalizedPaths[0])
                : request.FolderName.Trim();
            if (folderName.Length > 255)
            {
                return BadRequest(new { message = "Folder name must be 255 characters or fewer." });
            }

            document = new Document
            {
                Title = folderName,
                OwnerId = ownerId.Value
            };
        }

        var createdFilePaths = new List<string>(request.Files.Count);
        var uploadDirectory = string.Empty;
        await using var transaction = await _context.Database.BeginTransactionAsync(cancellationToken);
        try
        {
            if (isNewDocument)
            {
                _context.Documents.Add(document);
                await _context.SaveChangesAsync(cancellationToken);
            }

            uploadDirectory = GetDocumentDirectory(document.Id);
            Directory.CreateDirectory(uploadDirectory);
            var metadata = new List<UploadedFile>(request.Files.Count);

            for (var i = 0; i < request.Files.Count; i++)
            {
                var file = request.Files[i];
                var relativePath = normalizedPaths[i];
                var safeName = Path.GetFileName(relativePath);
                var destinationPath = GetSafeFilePath(uploadDirectory, relativePath);
                var destinationDirectory = Path.GetDirectoryName(destinationPath)
                    ?? throw new InvalidOperationException("Could not determine the upload destination directory.");
                Directory.CreateDirectory(destinationDirectory);

                await using (var destination = new FileStream(
                    destinationPath,
                    FileMode.CreateNew,
                    FileAccess.Write,
                    FileShare.None,
                    81920,
                    FileOptions.Asynchronous))
                {
                    createdFilePaths.Add(destinationPath);
                    await file.CopyToAsync(destination, cancellationToken);
                }

                metadata.Add(new UploadedFile
                {
                    Name = safeName,
                    RelativePath = relativePath,
                    Extension = Path.GetExtension(safeName),
                    SizeBytes = file.Length,
                    OwnerId = ownerId.Value,
                    DocumentId = document.Id,
                    CreatedAt = DateTime.UtcNow
                });
            }

            _context.UploadedFiles.AddRange(metadata);
            await _context.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);

            return Ok(new
            {
                documentId = document.Id,
                name = document.Title,
                files = metadata.Select(ToFileResponse)
            });
        }
        catch
        {
            foreach (var createdFilePath in createdFilePaths)
            {
                try
                {
                    if (System.IO.File.Exists(createdFilePath))
                    {
                        System.IO.File.Delete(createdFilePath);
                    }
                }
                catch (IOException cleanupError)
                {
                    _logger.LogError(cleanupError, "Failed to clean up uploaded file {FilePath}.", createdFilePath);
                }
                catch (UnauthorizedAccessException cleanupError)
                {
                    _logger.LogError(cleanupError, "Access denied while cleaning up uploaded file {FilePath}.", createdFilePath);
                }
            }

            if (isNewDocument && Directory.Exists(uploadDirectory))
            {
                try
                {
                    Directory.Delete(uploadDirectory, recursive: true);
                }
                catch (IOException cleanupError)
                {
                    _logger.LogError(cleanupError, "Failed to clean up uploaded files for document {DocumentId}.", document.Id);
                }
                catch (UnauthorizedAccessException cleanupError)
                {
                    _logger.LogError(cleanupError, "Access denied while cleaning up upload directory for document {DocumentId}.", document.Id);
                }
            }

            await transaction.RollbackAsync(CancellationToken.None);
            throw;
        }
    }

    [HttpGet]
    public async Task<IActionResult> ListDocuments(CancellationToken cancellationToken)
    {
        var ownerId = GetAuthenticatedUserId();
        if (ownerId is null)
        {
            return Unauthorized();
        }

        var email = User.FindFirstValue(JwtRegisteredClaimNames.Email)?.Trim().ToLowerInvariant();
        var documents = await _context.Documents
            .AsNoTracking()
            .Where(document => document.OwnerId == ownerId.Value
                || document.DocumentShares.Any(share =>
                    share.InvitedUserId == ownerId.Value
                    || (email != null && share.InvitedEmail == email)))
            .OrderByDescending(document => document.CreatedAt)
            .Select(document => new
            {
                document.Id,
                document.Title,
                document.CreatedAt,
                Files = document.UploadedFiles
                    .OrderBy(file => file.RelativePath)
                    .Select(file => new
                    {
                        file.Id,
                        file.Name,
                        file.RelativePath,
                        file.Extension,
                        file.SizeBytes,
                        file.OwnerId,
                        file.CreatedAt
                    })
                    .ToList()
            })
            .ToListAsync(cancellationToken);

        var entries = new List<object>();
        foreach (var document in documents)
        {
            entries.Add(new
            {
                id = $"folder-{document.Id}",
                documentId = document.Id,
                name = document.Title,
                relativePath = string.Empty,
                type = "folder",
                sizeBytes = (long?)null,
                createdAt = document.CreatedAt
            });

            var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in document.Files)
            {
                var segments = file.RelativePath.Split('/');
                var parentPath = string.Empty;
                foreach (var segment in segments.Take(segments.Length - 1))
                {
                    parentPath = parentPath.Length == 0 ? segment : $"{parentPath}/{segment}";
                    if (folders.Add(parentPath))
                    {
                        entries.Add(new
                        {
                            id = $"folder-{document.Id}-{parentPath}",
                            documentId = document.Id,
                            name = segment,
                            relativePath = parentPath,
                            type = "folder",
                            sizeBytes = (long?)null,
                            createdAt = document.CreatedAt
                        });
                    }
                }

                entries.Add(new
                {
                    id = file.Id,
                    documentId = document.Id,
                    name = file.Name,
                    relativePath = file.RelativePath,
                    type = "file",
                    extension = file.Extension,
                    sizeBytes = (long?)file.SizeBytes,
                    ownerId = file.OwnerId,
                    createdAt = file.CreatedAt
                });
            }
        }

        return Ok(entries);
    }

    [HttpGet("{id:int}/content")]
    public async Task<IActionResult> GetContent(int id, CancellationToken cancellationToken)
    {
        var ownerId = GetAuthenticatedUserId();
        if (ownerId is null)
        {
            return Unauthorized();
        }

        var uploadedFile = await _context.UploadedFiles
            .AsNoTracking()
            .FirstOrDefaultAsync(file => file.Id == id, cancellationToken);
        if (uploadedFile is null)
        {
            return NotFound();
        }

        if (await _authorization.GetAccessAsync(uploadedFile.DocumentId, User, cancellationToken) == DocumentAccessLevel.None)
            return NotFound();

        var filePath = GetSafeFilePath(GetDocumentDirectory(uploadedFile.DocumentId), uploadedFile.RelativePath);
        if (!System.IO.File.Exists(filePath))
        {
            return NotFound(new { message = "The stored file could not be found." });
        }

        var contentType = _contentTypes.TryGetContentType(uploadedFile.Name, out var detectedType)
            ? detectedType
            : "application/octet-stream";
        var content = await System.IO.File.ReadAllBytesAsync(filePath, cancellationToken);
        return File(content, contentType);
    }

    [HttpGet("{id:int}/shares")]
    public async Task<IActionResult> GetShares(int id, CancellationToken cancellationToken)
    {
        var access = await _authorization.GetAccessAsync(id, User, cancellationToken);
        if (access is not (DocumentAccessLevel.Owner or DocumentAccessLevel.Editor)) return NotFound();
        var document = await _context.Documents.AsNoTracking()
            .Include(item => item.Owner)
            .Include(item => item.DocumentShares).ThenInclude(share => share.InvitedUser)
            .FirstOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (document is null) return NotFound();
        var people = new List<object>
        {
            new { shareId = (int?)null, email = document.Owner.Email, displayName = document.Owner.Username,
                role = "Owner", isOwner = true, acceptedAt = (DateTime?)document.CreatedAt }
        };
        people.AddRange(document.DocumentShares.OrderBy(share => share.InvitedEmail).Select(share => (object)new
        {
            shareId = (int?)share.Id,
            email = share.InvitedEmail,
            displayName = share.InvitedUser?.Username ?? share.InvitedEmail,
            role = share.Role.ToString(),
            isOwner = false,
            acceptedAt = share.AcceptedAt
        }));
        return Ok(new { canManage = access == DocumentAccessLevel.Owner, people });
    }

    [HttpPost("{id:int}/shares")]
    public async Task<IActionResult> UpsertShares(int id, ShareDocumentRequest request, CancellationToken cancellationToken)
    {
        var userId = GetAuthenticatedUserId();
        if (userId is null) return Unauthorized();
        var access = await _authorization.GetAccessAsync(id, User, cancellationToken);
        if (access == DocumentAccessLevel.None) return NotFound();
        if (access != DocumentAccessLevel.Owner) return Forbid();

        var document = await _context.Documents.Include(item => item.Owner)
            .FirstOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (document is null) return NotFound();
        if (!Enum.TryParse<DocumentShareRole>(request.Role, true, out var role))
            return BadRequest(new { message = "Role must be Viewer or Editor." });
        if (request.Emails.Count is < 1 or > 50)
            return BadRequest(new { message = "Provide between 1 and 50 recipient email addresses." });
        if (request.PersonalMessage?.Length > 2000)
            return BadRequest(new { message = "Personal message must be 2000 characters or fewer." });

        var validator = new EmailAddressAttribute();
        var emails = new List<string>();
        foreach (var value in request.Emails)
        {
            var email = value.Trim().ToLowerInvariant();
            if (email.Length > 254 || !validator.IsValid(email))
                return BadRequest(new { message = $"Invalid email address: {value}" });
            if (!emails.Contains(email, StringComparer.Ordinal)) emails.Add(email);
        }
        if (emails.Contains(document.Owner.Email.Trim().ToLowerInvariant(), StringComparer.Ordinal))
            return BadRequest(new { message = "The document owner already has access." });

        var users = await _context.Users.Where(user => emails.Contains(user.Email.ToLower()))
            .ToDictionaryAsync(user => user.Email.ToLower(), cancellationToken);
        var changedShares = new List<DocumentShare>();
        var created = 0;
        foreach (var email in emails)
        {
            var share = await _context.DocumentShares.FirstOrDefaultAsync(
                item => item.DocumentId == id && item.InvitedEmail == email, cancellationToken);
            if (share is null)
            {
                share = new DocumentShare
                {
                    DocumentId = id,
                    InvitedEmail = email,
                    InvitedByUserId = userId.Value,
                    CreatedAt = DateTime.UtcNow
                };
                _context.DocumentShares.Add(share);
                created++;
            }
            else share.InvitedByUserId = userId.Value;
            share.InvitedUserId = users.TryGetValue(email, out var invited) ? invited.Id : null;
            share.Role = role;
            changedShares.Add(share);
        }
        await _context.SaveChangesAsync(cancellationToken);

        var baseUrl = (_configuration["Frontend:BaseUrl"] ?? "http://localhost:5173").TrimEnd('/');
        var firstFile = await _context.UploadedFiles.AsNoTracking().Where(file => file.DocumentId == id)
            .OrderBy(file => file.Id).Select(file => new { file.Id, file.Name, file.Extension })
            .FirstOrDefaultAsync(cancellationToken);
        var link = firstFile is null
            ? $"{baseUrl}/document/{id}"
            : $"{baseUrl}/document/{id}?fileId={firstFile.Id}&extension={Uri.EscapeDataString(firstFile.Extension)}&fileName={Uri.EscapeDataString(firstFile.Name)}";
        foreach (var share in changedShares)
        {
            var body = $"{request.PersonalMessage?.Trim()}\n\nYou have been invited to collaborate on \"{document.Title}\" as a {role.ToString().ToLowerInvariant()}.\n\nOpen: {link}";
            await _emailSender.SendInviteAsync(share.InvitedEmail, $"Invitation to {document.Title}", body, cancellationToken);
        }
        return created > 0
            ? StatusCode(StatusCodes.Status201Created, new { documentId = id, invitedEmails = emails })
            : Ok(new { documentId = id, invitedEmails = emails });
    }

    [HttpDelete("{id:int}/shares/{shareId:int}")]
    public async Task<IActionResult> RevokeShare(int id, int shareId, CancellationToken cancellationToken)
    {
        var userId = GetAuthenticatedUserId();
        if (userId is null) return Unauthorized();
        var access = await _authorization.GetAccessAsync(id, User, cancellationToken);
        if (access == DocumentAccessLevel.None) return NotFound();
        if (access != DocumentAccessLevel.Owner) return Forbid();
        var share = await _context.DocumentShares.FirstOrDefaultAsync(
            item => item.DocumentId == id && item.Id == shareId, cancellationToken);
        if (share is null) return NotFound();
        _context.DocumentShares.Remove(share);
        await _context.SaveChangesAsync(cancellationToken);
        return NoContent();
    }

    private int? GetAuthenticatedUserId()
    {
        var subject = User.FindFirstValue(JwtRegisteredClaimNames.Sub)
            ?? User.FindFirstValue(ClaimTypes.NameIdentifier);
        return int.TryParse(subject, out var userId) ? userId : null;
    }

    private string GetDocumentDirectory(int documentId) =>
        Path.Combine(_environment.ContentRootPath, "App_Data", "uploads", documentId.ToString());

    private static string GetSafeFilePath(string rootDirectory, string relativePath)
    {
        var root = Path.GetFullPath(rootDirectory);
        var fullPath = Path.GetFullPath(Path.Combine(root, relativePath.Replace('/', Path.DirectorySeparatorChar)));
        var rootPrefix = root.EndsWith(Path.DirectorySeparatorChar)
            ? root
            : root + Path.DirectorySeparatorChar;
        if (!fullPath.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("The resolved upload path escaped its document directory.");
        }

        return fullPath;
    }

    private static bool TryNormalizeRelativePath(string? path, out string normalizedPath)
    {
        normalizedPath = string.Empty;
        if (string.IsNullOrWhiteSpace(path) || path.IndexOf('\0') >= 0)
        {
            return false;
        }

        var normalized = path.Replace('\\', '/');
        if (normalized.StartsWith('/') || Path.IsPathRooted(normalized))
        {
            return false;
        }

        var segments = normalized.Split('/');
        if (segments.Any(segment =>
                string.IsNullOrWhiteSpace(segment)
                || segment is "." or ".."
                || segment.Contains(':')))
        {
            return false;
        }

        normalizedPath = string.Join('/', segments);
        return normalizedPath.Length <= 1024;
    }

    private static string GetFolderName(string relativePath)
    {
        var separator = relativePath.IndexOf('/');
        return separator > 0 ? relativePath[..separator] : "Uploaded folder";
    }

    private static object ToFileResponse(UploadedFile file) => new
    {
        file.Id,
        file.Name,
        file.RelativePath,
        file.Extension,
        file.SizeBytes,
        file.OwnerId,
        file.CreatedAt
    };
}

public sealed class ImportGuestDocumentRequest
{
    [Required, StringLength(255, MinimumLength = 1)]
    public string Title { get; set; } = string.Empty;
    [Required, StringLength(5_600_000, MinimumLength = 1)]
    public string StateBase64 { get; set; } = string.Empty;
}

public sealed class ShareDocumentRequest
{
    [Required, MinLength(1)]
    public List<string> Emails { get; set; } = [];
    [Required]
    public string Role { get; set; } = string.Empty;
    [StringLength(2000)]
    public string? PersonalMessage { get; set; }
}

public sealed class UploadFolderRequest
{
    [Required]
    public List<IFormFile> Files { get; set; } = [];

    [FromForm(Name = "relativePaths[]")]
    [Required]
    public List<string> RelativePaths { get; set; } = [];

    public int? DocumentId { get; set; }

    [StringLength(255)]
    public string? FolderName { get; set; }
}
