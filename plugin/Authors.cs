using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Jellyfin.Data.Enums;
using MediaBrowser.Controller.Dto;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>Names of authors as files spell them: "Weir, Andy", "J.K. Rowling" and "J. K. Rowling", "Neil Gaiman &amp; Terry Pratchett".</summary>
public static partial class AuthorNames
{
    [GeneratedRegex(@"\s*(?:[;|/]|\s&\s|\sand\s|\swith\s)\s*", RegexOptions.IgnoreCase)]
    private static partial Regex Between();

    // shops list everybody: "Robin Buss - translator"
    [GeneratedRegex(@"\s[-–(]\s*(?:translat|introduc|foreword|afterword|editor|edited|narrat|illustrat|adapt|contribut|read by|preface)", RegexOptions.IgnoreCase)]
    private static partial Regex NotTheAuthor();

    [GeneratedRegex(@"^(?:jr|sr|ii|iii|iv|ph\.?\s?d|m\.?\s?d|esq)\.?$", RegexOptions.IgnoreCase)]
    private static partial Regex Suffix();

    [GeneratedRegex(@"^(?:my[ _-]?)?(?:audio|e|comic)?[ _-]?(?:books?|epubs?|read|reading|listen|audio|text|library|fiction|non[ _-]?fiction|read[ _-]?(?:along|aloud)s?)$", RegexOptions.IgnoreCase)]
    private static partial Regex Shelf();

    /// <summary>A folder that sorts books by kind, not by who wrote them.</summary>
    public static bool IsShelf(string folder) => Shelf().IsMatch(folder.Trim());

    /// <summary>One name after the other, each as "First Last".</summary>
    public static IEnumerable<string> Split(string names)
    {
        foreach (var part in Between().Split(names))
        {
            var bits = part.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).ToList();
            for (var i = bits.Count - 1; i > 0; i--)
            {
                if (Suffix().IsMatch(bits[i])) { bits[i - 1] += $", {bits[i]}"; bits.RemoveAt(i); }
            }

            // "Weir, Andy" is one person, "Andy Weir, Ray Porter" are two
            if (bits.Count == 2 && !bits[0].Contains(' ', StringComparison.Ordinal)) { bits = [$"{bits[1]} {bits[0]}"]; }
            foreach (var b in bits) { if (KeyOf(b).Length > 0 && !NotTheAuthor().IsMatch(b)) { yield return b; } }
        }
    }

    /// <summary>The same for every spelling of a name: letters only, no accents.</summary>
    public static string KeyOf(string name) => new([.. name.Normalize(NormalizationForm.FormD).Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant)]);
}

/// <summary>A library of books by author: first the authors, then the books of one of them, series by series.</summary>
[ApiController]
[Route("ReadAlongFin/Libraries/{library:guid}")]
[Authorize]
public class AuthorsController(Shelf shelf, ILibraryManager libraryManager, IUserManager userManager, ILogger<AuthorsController> logger) : BookController(libraryManager, userManager, logger)
{
    private const int Covers = 3;
    private static readonly StringComparer _abc = StringComparer.Create(CultureInfo.InvariantCulture, CompareOptions.IgnoreCase | CompareOptions.IgnoreNonSpace | CompareOptions.IgnoreSymbols);
    private static readonly BaseItemKind[] _kinds = [BaseItemKind.Book, BaseItemKind.AudioBook];
    private static readonly ConcurrentDictionary<Guid, (DateTime Saved, DateTime At, string[] Names)> _known = new();
    private static readonly TimeSpan _oldest = TimeSpan.FromMinutes(10); // Jellyfin saves the names after the book: what was read in between must not stay
    private readonly IUserManager _users = userManager;

    /// <summary>{ authors: [{ name, books, covers: [{ id, tag }] }] }, from A to Z. A name of "" stands for books without an author.</summary>
    [HttpGet("Authors")]
    public async Task<ActionResult> Authors([FromRoute] Guid library)
    {
        var (books, _, denied) = await In(library).ConfigureAwait(false);
        if (books is null) { return denied!; }
        Response.Headers.CacheControl = "no-store";
        return new JsonResult(new
        {
            authors = ByAuthor(books).Select(a => new
            {
                name = a.Name,
                books = a.Books.Count,
                covers = a.Books.Where(b => b.HasImage(ImageType.Primary)).Take(Covers).Select(b => new { id = b.Id.ToString("N"), tag = b.GetImageInfo(ImageType.Primary, 0)?.DateModified.Ticks.ToString(CultureInfo.InvariantCulture) }),
            }),
        });
    }

    /// <summary>{ name, series: [{ name, books: [{ id, number }] }] }: the series from A to Z, each in the order of reading; at the end, with no name, what stands alone.</summary>
    [HttpGet("Books")]
    public async Task<ActionResult> Books([FromRoute] Guid library, [FromQuery] string? author)
    {
        var (books, mine, denied) = await In(library).ConfigureAwait(false);
        if (books is null) { return denied!; }
        var key = AuthorNames.KeyOf(author ?? string.Empty);
        if (ByAuthor(books).FirstOrDefault(a => a.Key == key) is not { Books: { } all } found) { return NotFound(); }

        // the tags of a recording are read once, and then remembered
        var placed = all.AsParallel().AsOrdered().WithDegreeOfParallelism(4).Select(b => (Book: b, Place: SeriesController.PlaceOf(b) ?? Others(b, mine).Select(SeriesController.PlaceOf).FirstOrDefault(p => p is not null))).ToList();
        var series = placed.Where(x => x.Place is not null).GroupBy(x => SeriesController.Plain(x.Place!.Name)).Where(g => g.Count() > 1).ToList();
        HashSet<Guid> inOne = [.. series.SelectMany(g => g).Select(x => x.Book.Id)];
        Response.Headers.CacheControl = "no-store";
        return new JsonResult(new
        {
            name = found.Name,
            series = series.Select(g => (Name: Usual(g.Select(x => x.Place!.Name)), Books: g.OrderBy(x => x.Place!.Number ?? decimal.MaxValue).ThenBy(x => x.Book.SortName, _abc).ToList()))
                .OrderBy(g => g.Name, _abc)
                .Select(g => new { name = g.Name, books = g.Books.Select(x => new { id = x.Book.Id.ToString("N"), number = x.Place!.Number }) })
                .Concat(placed.Where(x => !inOne.Contains(x.Book.Id)).ToList() is { Count: > 0 } alone ? [new { name = string.Empty, books = alone.Select(x => new { id = x.Book.Id.ToString("N"), number = (decimal?)null }) }] : []),
        });
    }

    /// <summary>The books of a library that this user may see, one for each title if that is how the library shows them.</summary>
    private async Task<(List<BaseItem>? Books, UserShelf? Mine, ActionResult? Denied)> In(Guid library)
    {
        if (!TryGetUser(out var userId, out var denied)) { return (null, null, denied); }
        var config = Plugin.Instance!.Configuration;

        // null when there is no such library OR this user may not open it: both look the same from outside
        if (!config.ByAuthor || library == Guid.Empty || _users.GetUserById(userId) is not { } user || Library.GetItemById<Folder>(library, userId) is not ICollectionFolder) { return (null, null, NotFound()); }
        var mine = await shelf.Within(userId, TimeSpan.FromSeconds(20)).ConfigureAwait(false);
        var hidden = config is { Formats: true, OneCard: true } ? mine?.Hidden : null;
        var all = Library.GetItemList(new InternalItemsQuery(user) { ParentId = library, IncludeItemTypes = _kinds, Recursive = true, DtoOptions = new DtoOptions(false) { EnableImages = true } });
        return ([.. all.Where(b => b.Path is not null && hidden?.Contains(b.Id) != true).OrderBy(b => b.SortName, _abc)], mine, null);

        // a book in two folders of the library is listed twice by Jellyfin as well
    }

    private List<(string Key, string Name, List<BaseItem> Books)> ByAuthor(List<BaseItem> books)
    {
        var all = books.SelectMany(b => NamesOf(b).Select(n => (Key: AuthorNames.KeyOf(n), Name: n, Book: b))).GroupBy(x => x.Key)
            .Select(g => (g.Key, Name: Usual(g.Select(x => x.Name)), Books: g.Select(x => x.Book).DistinctBy(b => b.Id).ToList()));
        return [.. all.OrderBy(a => a.Key.Length == 0).ThenBy(a => a.Name, _abc)]; // without an author: at the end
    }

    /// <summary>The other files of the same book: an EPUB often knows less than its recording.</summary>
    private IEnumerable<BaseItem> Others(BaseItem book, UserShelf? mine)
        => mine?.Books.GetValueOrDefault(book.Id) is { } of ? of.OfType<Guid>().Where(id => id != book.Id).Select(id => Library.GetItemById(id)).OfType<BaseItem>() : [];

    private string[] NamesOf(BaseItem book)
    {
        if (_known.TryGetValue(book.Id, out var k) && k.Saved == book.DateLastSaved && DateTime.UtcNow - k.At < _oldest) { return k.Names; }
        List<string> said = [.. Library.GetPeople(book).Where(p => p.Type == PersonKind.Author).Select(p => p.Name)];
        if (said.Count == 0 && book is AudioBook a) { said.AddRange(a.AlbumArtists.Count > 0 ? a.AlbumArtists : a.Artists); }
        string[] names = [.. said.SelectMany(AuthorNames.Split).DistinctBy(AuthorNames.KeyOf)];
        if (names.Length == 0) { names = [FolderOf(book)]; }
        if (_known.Count > 200_000) { _known.Clear(); }
        _known[book.Id] = (book.DateLastSaved, DateTime.UtcNow, names);
        return names;
    }

    /// <summary>Author\Title\file, also below a folder such as Audiobooks; or nothing.</summary>
    private string FolderOf(BaseItem book)
    {
        var root = Library.GetCollectionFolders(book).SelectMany(f => f.PhysicalLocations ?? []).Select(Path.TrimEndingDirectorySeparator).FirstOrDefault(l => book.Path.StartsWith(l + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase));
        var way = root is null ? [] : book.Path[(root.Length + 1)..].Split(Path.DirectorySeparatorChar);
        return way.SkipLast(2).FirstOrDefault(f => AuthorNames.KeyOf(f).Length > 0 && !AuthorNames.IsShelf(f)) ?? string.Empty;
    }

    /// <summary>The spelling that most of them have.</summary>
    private static string Usual(IEnumerable<string> names) => names.GroupBy(n => n).OrderByDescending(g => g.Count()).ThenByDescending(g => g.Key.Length).First().Key;
}
