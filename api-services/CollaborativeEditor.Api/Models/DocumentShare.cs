public enum DocumentShareRole
{
    Viewer,
    Editor
}

public class DocumentShare
{
    public int Id { get; set; }
    public int DocumentId { get; set; }
    public Document Document { get; set; } = null!;
    public string InvitedEmail { get; set; } = string.Empty;
    public int? InvitedUserId { get; set; }
    public User? InvitedUser { get; set; }
    public DocumentShareRole Role { get; set; }
    public int InvitedByUserId { get; set; }
    public User InvitedByUser { get; set; } = null!;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? AcceptedAt { get; set; }
}
