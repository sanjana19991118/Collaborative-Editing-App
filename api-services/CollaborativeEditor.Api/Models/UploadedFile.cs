using System.ComponentModel.DataAnnotations;

public sealed class UploadedFile
{
    public int Id { get; set; }

    [Required, MaxLength(255)]
    public string Name { get; set; } = string.Empty;

    [Required, MaxLength(1024)]
    public string RelativePath { get; set; } = string.Empty;

    [MaxLength(32)]
    public string Extension { get; set; } = string.Empty;

    public long SizeBytes { get; set; }

    public int OwnerId { get; set; }
    public User Owner { get; set; } = null!;

    public int DocumentId { get; set; }
    public Document Document { get; set; } = null!;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
