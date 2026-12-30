using System.Text.Json;
using System.Text.Json.Nodes;
using Jellyfin.Data.Enums;
using Jellyfin.Database.Implementations;
using MediaBrowser.Common.Api;
using MediaBrowser.Common.Extensions;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>Everybody's places in their books. The reader keeps them in Jellyfin's display preferences, under a name of its own.</summary>
public sealed class Places(IDbContextFactory<JellyfinDbContext> database)
{
    public const string Client = "ReadAlongFin"; // src/store.js

    public async Task<int> Count(string client = Client)
    {
        var db = await database.CreateDbContextAsync().ConfigureAwait(false);
        await using (db.ConfigureAwait(false))
        {
            return await db.CustomItemDisplayPreferences.CountAsync(p => p.Client == client && p.Key == "position").ConfigureAwait(false);
        }
    }

    public async Task Delete(string client = Client)
    {
        var db = await database.CreateDbContextAsync().ConfigureAwait(false);
        await using (db.ConfigureAwait(false))
        {
            await db.CustomItemDisplayPreferences.Where(p => p.Client == client).ExecuteDeleteAsync().ConfigureAwait(false);
            await db.ItemDisplayPreferences.Where(p => p.Client == client).ExecuteDeleteAsync().ConfigureAwait(false);
            await db.DisplayPreferences.Where(p => p.Client == client).ExecuteDeleteAsync().ConfigureAwait(false);
        }
    }
}

/// <summary>What people saved, as a whole. Administrators see how much there is and can delete it; they never see what it says.</summary>
[ApiController]
[Route("ReadAlongFin/Saved")]
[Authorize(Policy = Policies.RequiresElevation)]
public class SavedController(Places places, ILogger<SavedController> logger) : ControllerBase
{
    [HttpGet]
    public async Task<ActionResult> Count()
    {
        var p = Plugin.Instance!;
        static int Files(string folder) => Directory.Exists(folder) ? Directory.EnumerateFiles(folder, "*.json", SearchOption.AllDirectories).Count() : 0;
        Response.Headers.CacheControl = "no-store";
        return new JsonResult(new { places = await places.Count().ConfigureAwait(false), notes = Files(p.MarksFolder), histories = Files(p.HistoryFolder) });
    }

    /// <summary>For good. Uninstalling leaves these things alone, so this is the way to leave nothing behind.</summary>
    [HttpDelete]
    public async Task<ActionResult> Delete()
    {
        var p = Plugin.Instance!;
        try
        {
            await places.Delete().ConfigureAwait(false);
            new MarkStore(p.MarksFolder, logger).ForgetAll();
            new HistoryStore(p.HistoryFolder, logger).ForgetAll();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            logger.LogError(ex, "ReadAlongFin: not everything that people saved could be deleted");
            return StatusCode(500);
        }

        logger.LogInformation("ReadAlongFin: an administrator deleted everybody's places, notes and reading history");
        return NoContent();
    }
}

/// <summary>
/// Until 0.10 the plugin had another name, and so had everything that was saved with it. A later version finds those things
/// when it starts and gives them the new name. No released version ever used the old one, so this can go after 1.0.
/// </summary>
public sealed class FormerName(Places places, IDisplayPreferencesManager preferences, ILibraryManager library, IUserManager users, IServerApplicationHost host, ILogger<FormerName> logger) : IHostedService
{
    private const string Was = "GoldTV.ReadAlong", ClientWas = "GoldReadAlong";

    /// <summary>The settings, everybody's notes and their history. Has to be done before the settings are read.</summary>
    public static void MoveFiles(string configurations)
    {
        try
        {
            Move(Path.Combine(configurations, $"{Was}.xml"), Path.Combine(configurations, "ReadAlongFin.xml"));
            var old = Path.Combine(configurations, Was);
            if (!Directory.Exists(old)) { return; }
            foreach (var file in Directory.EnumerateFiles(old, "*", SearchOption.AllDirectories).ToList()) { Move(file, Path.Combine(configurations, "ReadAlongFin", Path.GetRelativePath(old, file))); }
            if (!Directory.EnumerateFiles(old, "*", SearchOption.AllDirectories).Any()) { Directory.Delete(old, true); }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // what could not be moved stays where it is, and the next start tries again
        }

        static void Move(string from, string to)
        {
            if (!File.Exists(from) || File.Exists(to)) { return; } // never over something newer
            Directory.CreateDirectory(Path.GetDirectoryName(to)!);
            File.Move(from, to);
        }
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        _ = Task.Run(() => MovePlaces(cancellationToken), cancellationToken);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    private async Task MovePlaces(CancellationToken ct)
    {
        try
        {
            while (!host.CoreStartupHasCompleted) { await Task.Delay(1000, ct).ConfigureAwait(false); }
            if (await places.Count(ClientWas).ConfigureAwait(false) == 0) { return; }
            var moved = 0;
            var books = library.GetItemList(new InternalItemsQuery { IncludeItemTypes = [BaseItemKind.Book, BaseItemKind.AudioBook], Recursive = true });
            foreach (var user in users.GetUsers().Select(u => u.Id).ToList())
            {
                foreach (var book in books)
                {
                    var had = preferences.ListCustomItemDisplayPreferences(user, $"goldreadalong-{book.Id:N}".GetMD5(), ClientWas);
                    if (!had.TryGetValue("position", out var place) || place is null) { continue; }
                    var id = $"readalongfin-{book.Id:N}".GetMD5();
                    var has = preferences.ListCustomItemDisplayPreferences(user, id, Places.Client);
                    if (string.CompareOrdinal(When(place), When(has.GetValueOrDefault("position"))) <= 0) { continue; } // the newer one stays
                    has["position"] = place;
                    preferences.SetCustomItemDisplayPreferences(user, id, Places.Client, has);
                    moved++;
                }
            }

            await places.Delete(ClientWas).ConfigureAwait(false);
            logger.LogInformation("ReadAlongFin: {Count} places were saved under the plugin's former name and have moved", moved);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "ReadAlongFin: places from before 0.11 could not be moved; the next start tries again");
        }
    }

    private static string When(string? position)
    {
        try { return position is null ? string.Empty : (JsonNode.Parse(position)?["updated"] as JsonValue)?.TryGetValue<string>(out var s) == true ? s : "0"; }
        catch (JsonException) { return "0"; }
    }
}
