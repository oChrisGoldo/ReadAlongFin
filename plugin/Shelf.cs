using System.Collections.Concurrent;
using Jellyfin.Data.Enums;
using MediaBrowser.Controller.Dto;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using MediaBrowser.Controller.Providers;
using MediaBrowser.Model.Dto;
using MediaBrowser.Model.Querying;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace GoldTV.ReadAlong;

/// <summary>What one user can see of every book. Books: each file -> [EPUB, audiobook, read-along], null where there is none.</summary>
/// <param name="Titles">How many books that are.</param>
/// <param name="Rated">The files that have an age rating.</param>
public sealed record UserShelf(IReadOnlyDictionary<Guid, Guid?[]> Books, HashSet<Guid> Hidden, int Titles, IReadOnlyDictionary<Guid, string> Rated);

/// <summary>Knows for every user which books exist as an EPUB, an audiobook and a read-along. Worked out when asked for, kept until a book comes or goes.</summary>
public sealed class Shelf(ILibraryManager library, IUserManager users, ILogger<Shelf> logger) : IHostedService
{
    private static readonly TimeSpan _busy = TimeSpan.FromSeconds(3); // during a scan books change all the time
    private static readonly TimeSpan _oldest = TimeSpan.FromMinutes(10); // what a user may see can change without a word
    private readonly ConcurrentDictionary<Guid, (long Version, DateTime At, UserShelf Shelf)> _known = new();
    private readonly Lock _lock = new();
    private static readonly BaseItemKind[] _kinds = [BaseItemKind.Book, BaseItemKind.AudioBook];
    private long _version;

    public Task StartAsync(CancellationToken cancellationToken)
    {
        library.ItemAdded += OnChange;
        library.ItemUpdated += OnChange;
        library.ItemRemoved += OnChange;
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken)
    {
        library.ItemAdded -= OnChange;
        library.ItemUpdated -= OnChange;
        library.ItemRemoved -= OnChange;
        return Task.CompletedTask;
    }

    private void OnChange(object? sender, ItemChangeEventArgs e)
    {
        if (e.Item is Book or AudioBook or CollectionFolder) { Interlocked.Increment(ref _version); }
    }

    public UserShelf Of(Guid userId)
    {
        if (Fresh(userId) is { } s) { return s; }
        lock (_lock) // the pages of a browser ask all at once
        {
            if (Fresh(userId) is { } done) { return done; }
            var version = Interlocked.Read(ref _version);
            var shelf = Build(userId);
            if (_known.Count > 200) { _known.Clear(); }
            _known[userId] = (version, DateTime.UtcNow, shelf);
            return shelf;
        }
    }

    private UserShelf? Fresh(Guid userId)
        => _known.TryGetValue(userId, out var k) && (DateTime.UtcNow - k.At) is var age && age < _oldest && (k.Version == Interlocked.Read(ref _version) || age < _busy) ? k.Shelf : null;

    private UserShelf Build(Guid userId)
    {
        if (users.GetUserById(userId) is not { } user) { return new UserShelf(new Dictionary<Guid, Guid?[]>(), [], 0, new Dictionary<Guid, string>()); }

        // asked as this user: a book they may not see is not there for them, and hides nothing
        var items = library.GetItemList(new InternalItemsQuery(user) { IncludeItemTypes = _kinds, Recursive = true, DtoOptions = new DtoOptions(false) });
        var titles = Group(items);
        Dictionary<Guid, Guid?[]> books = [];
        foreach (var t in titles)
        {
            Guid?[] of = [t.Of(BookFormat.Text)?.Id, t.Of(BookFormat.Audio)?.Id, t.Of(BookFormat.ReadAlong)?.Id];
            foreach (var f in t.Files)
            {
                books[f.Id] = [.. of];
                books[f.Id][(int)f.Format] = f.Id; // two EPUBs of one book: each stands for itself
            }
        }

        var hidden = Titles.Doubles(titles);
        if (hidden.Count > 0) { HideEmptyFolders(items, hidden); }
        return new UserShelf(books, hidden, titles.Count, items.Where(i => !string.IsNullOrEmpty(i.OfficialRating)).ToDictionary(i => i.Id, i => i.OfficialRating!));
    }

    /// <summary>Every book on the server, whoever may see it.</summary>
    public List<Title> Everything() => Group(library.GetItemList(new InternalItemsQuery { IncludeItemTypes = _kinds, Recursive = true, DtoOptions = new DtoOptions(false) }));

    private List<Title> Group(IReadOnlyList<BaseItem> items)
    {
        var places = library.GetVirtualFolders().Where(v => Guid.TryParse(v.ItemId, out _)).SelectMany(v => v.Locations.Select(l => (Root: Path.TrimEndingDirectorySeparator(l), Library: Guid.Parse(v.ItemId)))).OrderByDescending(p => p.Root.Length).ToList();
        var roots = Plugin.Instance?.Configuration.AudioRoots ?? [];
        List<BookFile> files = [];
        foreach (var i in items)
        {
            if (i.Path is not { Length: > 0 } path || FormatOf(i, roots, out var voice) is not { } format) { continue; }
            var (root, lib) = places.FirstOrDefault(p => path.StartsWith(p.Root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase));
            var folder = root is null ? string.Empty : Path.GetDirectoryName(path[(root.Length + 1)..]) ?? string.Empty;
            files.Add(new BookFile(i.Id, format, i.Name ?? string.Empty, path, folder, lib, voice, () => AuthorsOf(i, folder)));
        }

        return Titles.Group(files);
    }

    /// <summary>A folder whose books are all shown elsewhere would open empty.</summary>
    private static void HideEmptyFolders(IReadOnlyList<BaseItem> items, HashSet<Guid> hidden)
    {
        HashSet<Guid> full = [], empty = [];
        foreach (var i in items)
        {
            foreach (var p in i.GetParents().TakeWhile(p => p is not (ICollectionFolder or AggregateFolder or UserRootFolder))) { (hidden.Contains(i.Id) ? empty : full).Add(p.Id); }
        }

        empty.ExceptWith(full);
        hidden.UnionWith(empty);
    }

    private BookFormat? FormatOf(BaseItem item, string[] roots, out IReadOnlyList<string> voice)
    {
        voice = [];
        if (item is AudioBook) { return EpubAudio.TypeOf(item.Path) is null ? null : BookFormat.Audio; }
        if (!item.Path.EndsWith(".epub", StringComparison.OrdinalIgnoreCase)) { return null; }
        try
        {
            if (!EpubAudio.IsReadAlong(item.Path)) { return BookFormat.Text; }
            voice = [.. EpubAudio.List(item.Path, roots).Values.OfType<AudioSource>().Where(a => a.Kind == "library").Select(a => a.FilePath)];
            return BookFormat.ReadAlong;
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
        {
            logger.LogDebug(ex, "ReadAlongFin: cannot look into {Path}", item.Path);
            return BookFormat.Text;
        }
    }

    private List<string> AuthorsOf(BaseItem item, string folder)
    {
        List<string> names = [.. library.GetPeople(item).Where(p => p.Type == PersonKind.Author).Select(p => p.Name)];
        if (item is AudioBook a) { names.AddRange(a.Artists); names.AddRange(a.AlbumArtists); }
        if (names.Count == 0 && folder.Split(Path.DirectorySeparatorChar)[0] is { Length: > 0 } first && first != folder) { names.Add(first); } // Author\Title
        return names;
    }
}

[ApiController]
[Route("GoldReadAlong")]
[Authorize]
public class ShelfController(Shelf shelf, Ratings ratings, ILibraryManager libraryManager, IUserManager userManager, ILogger<ShelfController> logger) : BookController(libraryManager, userManager, logger)
{
    /// <summary>For the symbols: { books: { id: [EPUB, audiobook, read-along] } }, with 0 for what does not exist.</summary>
    [HttpGet("Formats")]
    public ActionResult Formats()
    {
        if (!TryGetUser(out var userId, out var denied)) { return denied; }
        if (!Plugin.Instance!.Configuration.Formats) { return NotFound(); }
        Response.Headers.CacheControl = "no-store";
        var mine = shelf.Of(userId);
        var books = mine.Books.ToDictionary(b => b.Key.ToString("N"), b => b.Value.Select(id => id is { } x ? (object)x.ToString("N") : 0));
        return User.IsInRole("Administrator")
            ? new JsonResult(new { books, rated = mine.Rated.ToDictionary(r => r.Key.ToString("N"), r => r.Value), ratings = ratings.Choices.Select(c => new[] { c.Value, c.Means }) }) // they can give a rating on the page of a book
            : new JsonResult(new { books });
    }
}

/// <summary>
/// One card for each book, in Jellyfin's web pages only: other apps have no symbols to open the hidden files with.
/// Nothing is changed in the library; the ids are added to what a page asks for ("excludeItemIds"), so that pages and
/// numbers stay right. It also puts "Not rated" into Jellyfin's filter menu, for books. What somebody asks for by name is never hidden: favorites, what they are in the middle of, single items.
/// </summary>
public sealed class OneCard(Shelf shelf, ILogger<OneCard> logger) : IAsyncActionFilter
{
    private const int More = 60; // so that a row of the newest is still full
    private const string NotRated = "Not rated"; // in Jellyfin's own filter menu, below the ratings that there are

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        HashSet<Guid>? hidden = null;
        int? asked = null;
        UserShelf? offer = null;
        try
        {
            if (Plugin.Instance?.Configuration is { Enabled: true } c && context.ActionDescriptor is ControllerActionDescriptor a && context.HttpContext.Request.Method == "GET"
                && context.HttpContext.Request.Headers.UserAgent.ToString().Contains("Mozilla/", StringComparison.Ordinal))
            {
                var args = context.ActionArguments;
                var one = c is { Formats: true, OneCard: true };
                if (a.ControllerName == "Items" && Arg(args, "officialRatings") is string[] r && r.Contains(NotRated) && ShelfFor(context) is { } s)
                {
                    // Jellyfin can ask for ratings or for none, not for both at once: leave out what has another one
                    args["officialRatings"] = Array.Empty<string>();
                    args["excludeItemIds"] = (Guid[])[.. Arg(args, "excludeItemIds") as Guid[] ?? [], .. s.Rated.Where(x => !r.Contains(x.Value)).Select(x => x.Key)];
                }

                if (a.ControllerName == "Filter" && a.ActionName == "GetQueryFiltersLegacy" && Books(args)) { offer = ShelfFor(context); }
                else if (!one) { }
                else if (a.ControllerName == "Items" && a.ActionName is "GetItems" or "GetItemsByUserIdLegacy") { if (Wanted(args) && For(context) is { Count: > 0 } h) { args["excludeItemIds"] = (Guid[])[.. Arg(args, "excludeItemIds") as Guid[] ?? [], .. h]; } }
                else if (a.ControllerName == "UserLibrary" && a.ActionName is "GetLatestMedia" or "GetLatestMediaLegacy" && Books(args))
                {
                    hidden = For(context);
                    if (hidden is { Count: > 0 } && Arg(args, "limit") is int n) { asked = n; args["limit"] = n + Math.Min(More, hidden.Count); }
                }
                else if (a.ControllerName == "HomeScreen" || context.HttpContext.Request.Path.StartsWithSegments("/HomeScreen/Section")) { hidden = For(context); } // rows of the Home Screen Sections plugin
            }
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "ReadAlongFin: books are listed one by one"); // never stand in the way of a list
        }

        var done = await next().ConfigureAwait(false);
        if (offer is not null && done.Result is ObjectResult { Value: QueryFiltersLegacy { OfficialRatings.Length: > 0 } menu } && offer.Rated.Count < offer.Books.Count) { menu.OfficialRatings = [.. menu.OfficialRatings, NotRated]; }
        if (hidden is not { Count: > 0 } || done.Result is not ObjectResult { Value: { } value } result) { return; }
        if (value is IEnumerable<BaseItemDto> list) { var shown = list.Where(i => !hidden.Contains(i.Id)); result.Value = asked is { } n ? shown.Take(n).ToArray() : shown.ToArray(); }
        else if (value is QueryResult<BaseItemDto> q && q.Items.Any(i => hidden.Contains(i.Id))) { result.Value = new QueryResult<BaseItemDto>(q.StartIndex, q.TotalRecordCount - q.Items.Count(i => hidden.Contains(i.Id)), [.. q.Items.Where(i => !hidden.Contains(i.Id))]); }
    }

    private static object? Arg(IDictionary<string, object?> args, string name) => args.TryGetValue(name, out var v) ? v : null;

    private HashSet<Guid>? For(ActionExecutingContext c) => ShelfFor(c)?.Hidden;

    private UserShelf? ShelfFor(ActionExecutingContext c)
        => (Arg(c.ActionArguments, "userId") is Guid g && g != Guid.Empty) || Guid.TryParse(c.HttpContext.User.FindFirst("Jellyfin-UserId")?.Value, out g) ? shelf.Of(g) : null;

    private static bool Books(IDictionary<string, object?> args)
        => Arg(args, "includeItemTypes") is not BaseItemKind[] { Length: > 0 } types || types.Any(t => t is BaseItemKind.Book or BaseItemKind.AudioBook or BaseItemKind.Folder);

    private static bool Wanted(IDictionary<string, object?> args)
        => Books(args) && Arg(args, "ids") is not Guid[] { Length: > 0 } && Arg(args, "isFavorite") is not true
            && !(Arg(args, "filters") is ItemFilter[] f && f.Any(x => x is ItemFilter.IsFavorite or ItemFilter.IsResumable or ItemFilter.Likes));
}

/// <summary>
/// Audiobooks get the name of their folder in Jellyfin, and download tools write "Hell Divers II_ Ghosts [B01M0RXA2W]". This
/// makes it "Hell Divers II: Ghosts", in Jellyfin only. Jellyfin also sorts audiobooks like songs: by track number, "The …"
/// under T, and all of them before the first EPUB, because it writes only the others in small letters. With a sort title
/// of its own an audiobook stands where the book would stand.
/// </summary>
public sealed class AudiobookNames : ICustomMetadataProvider<AudioBook>, IHasItemChangeMonitor
{
    public string Name => "ReadAlongFin: audiobook names";

    public Task<ItemUpdateType> FetchAsync(AudioBook item, MetadataRefreshOptions options, CancellationToken cancellationToken)
    {
        if (!Untidy(item)) { return Task.FromResult(ItemUpdateType.None); }
        item.Name = Titles.Tidy(item.Name);
        if (string.IsNullOrEmpty(item.ForcedSortName)) { item.ForcedSortName = item.Name; }
        return Task.FromResult(ItemUpdateType.MetadataImport);
    }

    /// <summary>Books that were there before the plugin are looked at with the next scan.</summary>
    public bool HasChanged(BaseItem item, IDirectoryService directoryService) => item is AudioBook a && Untidy(a);

    private static bool Untidy(AudioBook a) => Plugin.Instance?.Configuration is { Enabled: true, Audiobooks: true, TidyNames: true } && !a.IsLocked && !a.LockedFields.Contains(MediaBrowser.Model.Entities.MetadataField.Name)
        && a.Name is { Length: > 0 } && Titles.Tidy(a.Name) is { Length: > 0 } t && (t != a.Name || string.IsNullOrEmpty(a.ForcedSortName));
}
