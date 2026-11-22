# Collaborative-Editing-App

CollaborativeEditor.Api/
├── Controllers/
│   └── WeatherForecastController.cs   (Default template controller)
├── Data/
│   └── AppDbContext.cs                (Entity Framework database context & mappings)
├── Models/
│   ├── Document.cs                    (Document entity model)
│   ├── DocumentAccess.cs              (Access control / role mapping model)
│   ├── DocumentVersion.cs             (Version snapshots / CRDT binary state model)
│   └── User.cs                        (User authentication entity model)
├── Properties/
│   └── launchSettings.json            (Local development server ports)
├── appsettings.json                   (Database connection string configuration)
├── appsettings.Development.json
├── CollaborativeEditor.Api.csproj     (Project file with installed EF Core NuGet packages)
└── Program.cs                         (Entry point, DI container, and middleware configuration)

# Create a new .NET Web API project
dotnet new webapi -n CollaborativeEditor.Api
cd CollaborativeEditor.Api

# Install Entity Framework Core and the PostgreSQL provider package
dotnet add package Npgsql.EntityFrameworkCore.PostgreSQL
dotnet add package Microsoft.EntityFrameworkCore.Design