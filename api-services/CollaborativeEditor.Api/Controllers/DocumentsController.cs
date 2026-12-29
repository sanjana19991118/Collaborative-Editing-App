using System.ComponentModel.DataAnnotations;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using CollaborativeEditor.Api.Data;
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
    private readonly FileExtensionContentTypeProvider _contentTypes = new();

    public DocumentsController(
        AppDbContext context,
        IWebHostEnvironment environment,
        ILogger<DocumentsController> logger)
    {
        _context = context;
        _environment = environment;
        _logger = logger;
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
            var existingDocument = await _context.Documents
                .AsNoTracking()
                .FirstOrDefaultAsync(
                    item => item.Id == documentId && item.OwnerId == ownerId.Value,
                    cancellationToken);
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

        var documents = await _context.Documents
            .AsNoTracking()
            .Where(document => document.OwnerId == ownerId.Value)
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
            .FirstOrDefaultAsync(file => file.Id == id && file.OwnerId == ownerId.Value, cancellationToken);
        if (uploadedFile is null)
        {
            return NotFound();
        }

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
