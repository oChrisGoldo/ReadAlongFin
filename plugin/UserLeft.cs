using Jellyfin.Data.Events.Users;
using MediaBrowser.Controller.Events;
using Microsoft.Extensions.Logging;

namespace GoldTV.ReadAlong;

/// <summary>When a user is removed from Jellyfin, their bookmarks, notes and history go too, as their places do.</summary>
public sealed class UserLeft(ILogger<UserLeft> logger) : IEventConsumer<UserDeletedEventArgs>
{
    public Task OnEvent(UserDeletedEventArgs eventArgs)
    {
        try
        {
            if (Plugin.Instance is { } plugin)
            {
                new MarkStore(plugin.MarksFolder, logger).Forget(eventArgs.Argument.Id);
                new HistoryStore(plugin.HistoryFolder, logger).Forget(eventArgs.Argument.Id);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning(ex, "ReadAlongFin: something of a removed user is still there");
        }

        return Task.CompletedTask;
    }
}
