using Microsoft.EntityFrameworkCore;

namespace CollaborativeEditor.Api.Data;

public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }

    public DbSet<User> Users { get; set; }
    public DbSet<Document> Documents { get; set; }
    public DbSet<DocumentAccess> DocumentAccesses { get; set; }
    public DbSet<DocumentVersion> DocumentVersions { get; set; }
    public DbSet<UploadedFile> UploadedFiles { get; set; }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<DocumentAccess>()
            .HasKey(da => new { da.DocumentId, da.UserId });

        modelBuilder.Entity<DocumentAccess>()
            .HasOne(da => da.Document)
            .WithMany(d => d.DocumentAccesses)
            .HasForeignKey(da => da.DocumentId);

        modelBuilder.Entity<DocumentAccess>()
            .HasOne(da => da.User)
            .WithMany(u => u.DocumentAccesses)
            .HasForeignKey(da => da.UserId);

        modelBuilder.Entity<UploadedFile>()
            .HasOne(file => file.Owner)
            .WithMany()
            .HasForeignKey(file => file.OwnerId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<UploadedFile>()
            .HasOne(file => file.Document)
            .WithMany(document => document.UploadedFiles)
            .HasForeignKey(file => file.DocumentId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<UploadedFile>()
            .HasIndex(file => new { file.DocumentId, file.RelativePath })
            .IsUnique();
    }
}