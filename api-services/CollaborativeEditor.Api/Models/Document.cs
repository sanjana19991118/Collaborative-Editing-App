using System;
using System.Collections.Generic;

public class Document
{
    public int Id { get; set; }
    public string Title { get; set; }
    public int OwnerId { get; set; }
    public User Owner { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

    public ICollection<DocumentAccess> DocumentAccesses { get; set; } = new List<DocumentAccess>();
    public ICollection<DocumentShare> DocumentShares { get; set; } = new List<DocumentShare>();
    public ICollection<DocumentVersion> DocumentVersions { get; set; } = new List<DocumentVersion>();
    public ICollection<UploadedFile> UploadedFiles { get; set; } = new List<UploadedFile>();
}