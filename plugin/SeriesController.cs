using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Jellyfin.Data.Enums;
using MediaBrowser.Controller.Dto;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace GoldTV.ReadAlong;

/// <summary>Which book comes next, for the moment when one ends.</summary>
[ApiController]
[Route("GoldReadAlong")]
[Authorize]
public partial class SeriesController(ILibraryManager libraryManager, IUserManager userManager, ILogger<SeriesController> logger)
    : BookController(libraryManager, userManager, logger)
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(4); // for tags on a slow disk; what was read is remembered
    private readonly IUserManager _users = userManager;

    /// <summary>"Blood of Elves: Booktrack Edition": whoever listens to one edition goes on with the same.</summary>
    [GeneratedRegex(@"[:_(\-–]\s*([^:_()\-–]*\bedition)\b", RegexOptions.IgnoreCase)]
    private static partial Regex Edition();

    [HttpGet("Items/{itemId:guid}/Next")]
    public ActionResult Next([FromRoute] Guid itemId)
    {
        if (!TryGetBook(itemId, out var book, out var userId, out var denied))
        {
            return denied;
        }

        Response.Headers.CacheControl = "no-store";
        if (PlaceOf(book) is not { } here)
        {
            return new JsonResult(new { series = (string?)null, number = (decimal?)null, next = (object?)null });
        }

        var next = here.Until is { } n && _users.GetUserById(userId) is { } user ? Find(book, here.Name, n, user) : null;
        return new JsonResult(new
        {
            series = here.Name,
            number = here.Number,
            next = next is { } x ? new { id = x.Item.Id.ToString("N"), title = FactsOf(x.Item).Title, number = x.Number, audio = x.Item is AudioBook } : null,
        });
    }

    private (BaseItem Item, decimal Number)? Find(BaseItem book, string series, decimal number, Jellyfin.Database.Implementations.Entities.User user)
    {
        // asked as this user: what they may not see is not offered
        var all = Library.GetItemList(new InternalItemsQuery(user)
        {
            IncludeItemTypes = Plugin.Instance!.Configuration.Audiobooks ? [BaseItemKind.Book, BaseItemKind.AudioBook] : [BaseItemKind.Book],
            Recursive = true,
            DtoOptions = new DtoOptions(false),
        });
        string wanted = Plain(series), folder = FolderOf(book), edition = EditionOf(book);
        var spent = Stopwatch.StartNew();
        return all.Where(i => i.Id != book.Id && i.Path is not null && (i is AudioBook ? EpubAudio.TypeOf(i.Path) is not null : i.Path.EndsWith(".epub", StringComparison.OrdinalIgnoreCase)))
            .OrderByDescending(i => i.Path.Contains(folder, StringComparison.OrdinalIgnoreCase)) // the same author's first
            .Select(i => (Item: i, Place: i is AudioBook && spent.Elapsed > Patience ? null : PlaceOf(i)))
            .Where(x => x.Place?.Number > number && Plain(x.Place.Name) == wanted && System.IO.File.Exists(x.Item.Path))
            .OrderBy(x => x.Place!.Number)
            .ThenByDescending(x => x.Item is AudioBook == book is AudioBook)
            .ThenByDescending(x => EditionOf(x.Item) == edition)
            .ThenBy(x => x.Item.Name?.Length ?? 0)
            .Select(x => ((BaseItem, decimal)?)(x.Item, x.Place!.Number!.Value)).FirstOrDefault();
    }

    /// <summary>What Jellyfin knows (from the EPUB, or typed in by hand) comes first, then the tags of the file.</summary>
    private static SeriesPlace? PlaceOf(BaseItem item)
    {
        if (item is IHasSeries { SeriesName: { Length: > 0 } name })
        {
            return item.IndexNumber is null && item is AudioBook && SeriesTags.Of(item.Path) is { } t ? t with { Name = name } : new SeriesPlace(name, (decimal?)item.IndexNumber);
        }

        return item is AudioBook ? SeriesTags.Of(item.Path) : null;
    }

    /// <summary>In Author\Series\Title\file or Author\Title\file: \Author\. A guess that only decides which files are looked at first.</summary>
    private string FolderOf(BaseItem book)
    {
        var root = Library.GetCollectionFolders(book).SelectMany(f => f.PhysicalLocations ?? []).FirstOrDefault(l => book.Path.StartsWith(l, StringComparison.OrdinalIgnoreCase));
        var first = root is null ? null : book.Path[root.Length..].Trim(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar).Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)[0];
        return first is { Length: > 0 } ? $"{Path.DirectorySeparatorChar}{first}{Path.DirectorySeparatorChar}" : Path.GetDirectoryName(book.Path)!;
    }

    private static string EditionOf(BaseItem item) => Edition().Match(item.Name ?? string.Empty) is { Success: true } m ? Plain(m.Groups[1].Value) : string.Empty;

    private static string Plain(string s)
    {
        var flat = new string(s.Normalize(NormalizationForm.FormD).Where(c => CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark).ToArray()).Trim().ToLowerInvariant();
        foreach (var article in new[] { "the ", "a ", "an " }) { if (flat.StartsWith(article, StringComparison.Ordinal)) { flat = flat[article.Length..]; break; } }
        if (flat.EndsWith(" series", StringComparison.Ordinal)) { flat = flat[..^7]; }
        return new string(flat.Where(char.IsLetterOrDigit).ToArray());
    }
}
