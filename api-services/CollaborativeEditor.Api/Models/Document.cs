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

    public ICollection<DocumentAccess> DocumentAccesses { get; set; }
    public ICollection<DocumentVersion> DocumentVersions { get; set; }
}