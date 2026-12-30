using System.Text.RegularExpressions;
using Jellyfin.Data;
using Jellyfin.Data.Enums;
using Jellyfin.Database.Implementations.Enums;
using MediaBrowser.Common.Api;
using MediaBrowser.Controller.Configuration;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;
using MediaBrowser.Model.Globalization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>
/// Age ratings of books. Films bring theirs along, books and audiobooks have none, so the limits of a child's account do
/// not touch them. A rating given here is Jellyfin's own: its limits, its filters and its pages use it. It belongs to the
/// book, not to one of its files: the EPUB, the audiobook and the read-along that is made later all get the same one.
/// </summary>
public sealed partial class Ratings(Shelf shelf, ILibraryManager library, ILocalizationManager localization, IServerConfigurationManager server, ILogger<Ratings> logger) : IHostedService, IDisposable
{
    private static readonly (string Value, string Means)[] _american = [("G", "everyone"), ("PG", "10+"), ("PG-13", "13+"), ("R", "17+"), ("NC-17", "adults")];
    private static readonly (string Value, string Means)[] _byAge = [("0+", "everyone"), ("6+", ""), ("10+", ""), ("13+", ""), ("16+", ""), ("18+", "adults")];
    private Timer? _timer;

    [GeneratedRegex(@"\b(?:child(?:ren)?(?:['’]?s)?|kids|juvenile|picture books?)\b", RegexOptions.IgnoreCase)]
    private static partial Regex ForChildren();

    [GeneratedRegex(@"\b(?:teens?|young adult)\b", RegexOptions.IgnoreCase)]
    private static partial Regex ForTeens();

    [GeneratedRegex(@"\b(?:erotica|erotic|adults only)\b", RegexOptions.IgnoreCase)]
    private static partial Regex ForAdults();

    public (string Value, string Means)[] Choices => server.Configuration.MetadataCountryCode is null or "" or "US" ? _american : _byAge;

    /// <summary>What the shop's own shelf says about a book. Nothing is guessed from the title or the writer.</summary>
    public string? Hint(IEnumerable<string> genres)
    {
        var all = string.Join(" | ", genres);
        var us = ReferenceEquals(Choices, _american);
        return ForAdults().IsMatch(all) ? (us ? "NC-17" : "18+") : ForTeens().IsMatch(all) ? (us ? "PG-13" : "13+") : ForChildren().IsMatch(all) ? (us ? "PG" : "10+") : null; // shops put Harry Potter and Percy Jackson there
    }

    /// <summary>Empty takes the rating away. Unknown ones are refused: Jellyfin would treat them like none.</summary>
    public bool Knows(string rating) => rating.Length == 0 || (rating.Length < 20 && localization.GetRatingScore(rating, server.Configuration.MetadataCountryCode) is not null);

    /// <summary>Gives a rating, as Jellyfin's own metadata editor does.</summary>
    public async Task Set(IEnumerable<Guid> files, string rating)
    {
        foreach (var id in files)
        {
            if (library.GetItemById(id) is not { } item || (item.OfficialRating ?? string.Empty) == rating) { continue; }
            item.OfficialRating = rating.Length == 0 ? null : rating;
            // locked: a later scan may find other metadata, but the limits of a child must not change by themselves
            item.LockedFields = [.. item.LockedFields.Where(f => f != MetadataField.OfficialRating), .. rating.Length == 0 ? Array.Empty<MetadataField>() : [MetadataField.OfficialRating]];
            item.OnMetadataChanged();
            await item.UpdateToRepositoryAsync(ItemUpdateType.MetadataEdit, CancellationToken.None).ConfigureAwait(false);
        }
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        _timer = new Timer(_ => Pass().GetAwaiter().GetResult());
        library.ItemAdded += OnNew;
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken)
    {
        library.ItemAdded -= OnNew;
        _timer?.Change(Timeout.Infinite, Timeout.Infinite);
        return Task.CompletedTask;
    }

    public void Dispose() => _timer?.Dispose();

    private void OnNew(object? sender, ItemChangeEventArgs e)
    {
        if (e.Item is Book or AudioBook) { _timer?.Change(TimeSpan.FromSeconds(8), Timeout.InfiniteTimeSpan); } // the last of a scan
    }

    /// <summary>A new file of a book that has a rating gets it too: the read-along of a book for adults must not be there for everyone.</summary>
    private async Task Pass()
    {
        try
        {
            var (titles, items) = shelf.Everything();
            foreach (var t in titles.Where(t => t.Files.Count > 1))
            {
                var files = t.Files.Select(f => items[f.Id]).ToList();
                var ratings = files.Select(f => f.OfficialRating).Where(r => !string.IsNullOrEmpty(r)).Distinct().ToList();
                var without = files.Where(f => string.IsNullOrEmpty(f.OfficialRating)).Select(f => f.Id).ToList();
                if (ratings.Count == 0 || without.Count == 0) { continue; }
                // several: the strictest
                var rating = ratings.MaxBy(r => localization.GetRatingScore(r!, server.Configuration.MetadataCountryCode)?.Score ?? -1)!;
                await Set(without, rating).ConfigureAwait(false);
                logger.LogInformation("ReadAlongFin: {Title} is rated {Rating}, now in every format", files[0].Name, rating);
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "ReadAlongFin: age ratings were not passed on"); // a timer has nobody who could catch it
        }
    }
}

[ApiController]
[Route("ReadAlongFin/Ratings")]
[Authorize(Policy = Policies.RequiresElevation)]
public class RatingsController(Ratings ratings, Shelf shelf, ILibraryManager libraryManager, IUserManager userManager, ILogger<RatingsController> logger) : BookController(libraryManager, userManager, logger)
{
    private readonly IUserManager _users = userManager;

    public sealed record Change(Guid[] Ids, string? Rating);

    /// <summary>Every book with its rating, and what each account sees because of them.</summary>
    [HttpGet]
    public ActionResult All()
    {
        if (Plugin.Instance?.Configuration.Enabled != true) { return NotFound(); }
        Response.Headers.CacheControl = "no-store";
        var (titles, items) = shelf.Everything();
        var books = titles.Select(t =>
        {
            var files = t.Files.Select(f => (File: f, Item: items[f.Id])).ToList();
            var face = files.MaxBy(x => (int)x.File.Format);
            var way = face.File.Folder.Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries);
            var found = files.Select(x => x.Item.OfficialRating ?? string.Empty).Distinct().ToList();
            var genres = files.SelectMany(x => x.Item.Genres).Distinct().ToList();
            return new
            {
                id = face.File.Id.ToString("N"),
                title = Titles.Tidy(face.Item.Name ?? string.Empty),
                author = FactsOf(face.Item).Author is { Length: > 0 } a ? a : way.FirstOrDefault() ?? string.Empty,
                series = way.Length > 2 ? way[1] : string.Empty,
                rating = found.Count == 1 ? found[0] : found.FirstOrDefault(r => r.Length > 0),
                genres,
                hint = found.All(r => r.Length == 0) ? ratings.Hint(genres) : null,
            };
        }).ToList();

        // counted from the ids alone: to work out the whole shelf of every account takes minutes where there are many of both
        int Sees(Jellyfin.Database.Implementations.Entities.User u)
        {
            HashSet<Guid> theirs = [.. Library.GetItemIds(new InternalItemsQuery(u) { IncludeItemTypes = [BaseItemKind.Book, BaseItemKind.AudioBook], Recursive = true })];
            return titles.Count(t => t.Files.Any(f => theirs.Contains(f.Id)));
        }

        var accounts = _users.GetUsers().Select(u => new
        {
            id = u.Id.ToString("N"),
            name = u.Username,
            limit = u.MaxParentalRatingScore,
            withoutRating = !u.GetPreferenceValues<UnratedItem>(PreferenceKind.BlockUnratedItems).Contains(UnratedItem.Book),
            sees = Sees(u),
        }).ToList();
        return new JsonResult(new { choices = ratings.Choices.Select(c => new { value = c.Value, means = c.Means }), books, accounts });
    }

    [HttpPost]
    public async Task<ActionResult> Set([FromBody] Change change)
    {
        if (Plugin.Instance?.Configuration.Enabled != true) { return NotFound(); }
        var rating = change.Rating?.Trim() ?? string.Empty;
        if (change.Ids is not { Length: > 0 and <= 5000 } || !ratings.Knows(rating)) { return BadRequest(); }
        HashSet<Guid> wanted = [.. change.Ids];

        // a book is rated as a whole; what is not a book is left alone
        var files = shelf.Everything().Titles.Where(t => t.Files.Any(f => wanted.Contains(f.Id))).SelectMany(t => t.Files.Select(f => f.Id)).ToList();
        if (files.Count == 0) { return NotFound(); }
        await ratings.Set(files, rating).ConfigureAwait(false);
        return NoContent();
    }
}
