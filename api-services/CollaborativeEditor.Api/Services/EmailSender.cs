using System.Net;
using System.Net.Mail;

namespace CollaborativeEditor.Api.Services;

public interface IEmailSender
{
    Task SendInviteAsync(string recipient, string subject, string body, CancellationToken cancellationToken);
}

public sealed class ConfiguredSmtpEmailSender(IConfiguration configuration) : IEmailSender
{
    public async Task SendInviteAsync(string recipient, string subject, string body, CancellationToken cancellationToken)
    {
        var settings = configuration.GetSection("Email");
        using var client = new SmtpClient(settings["SmtpHost"]!, int.TryParse(settings["SmtpPort"], out var port) ? port : 587)
        {
            EnableSsl = !bool.TryParse(settings["EnableSsl"], out var ssl) || ssl
        };
        if (!string.IsNullOrWhiteSpace(settings["Username"]))
            client.Credentials = new NetworkCredential(settings["Username"], settings["Password"]);
        using var message = new MailMessage(settings["FromAddress"]!, recipient, subject, body);
        await client.SendMailAsync(message, cancellationToken);
    }
}

public sealed class LoggingEmailSender(ILogger<LoggingEmailSender> logger) : IEmailSender
{
    public Task SendInviteAsync(string recipient, string subject, string body, CancellationToken cancellationToken)
    {
        logger.LogInformation("Email is not configured; invitation to {Recipient} was recorded but not sent.", recipient);
        return Task.CompletedTask;
    }
}
