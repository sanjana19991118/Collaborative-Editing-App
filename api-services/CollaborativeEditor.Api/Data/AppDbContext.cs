using Microsoft.EntityFrameworkCore;

public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }

    public DbSet<User> Users { get; set; }
    public DbSet<Document> Documents { get; set; }
    public DbSet<DocumentAccess> DocumentAccesses { get; set; }
    public DbSet<DocumentVersion> DocumentVersions { get; set; }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        // Configure composite primary key for DocumentAccess mapping table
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
    }
}