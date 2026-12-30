using System.Text.RegularExpressions;
using Jellyfin.Data;
using Jellyfin.Data.Enums;
using Jellyfin.Database.Implementations.Enums;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace GoldTV.ReadAlong;

/// <summary>What every address about a book has in common: who asks, and may they see this book.</summary>
public abstract partial class BookController(ILibraryManager libraryManager, IUserManager userManager, ILogger logger) : ControllerBase
{
    protected ILibraryManager Library { get; } = libraryManager;

    protected ILogger Log { get; } = logger;

    [GeneratedRegex(@"\s*\[[^\]]*\]\s*")]
    private static partial Regex Brackets();

    /// <summary>The signed-in user. An API key has no user behind it and is refused.</summary>
    protected bool TryGetUser(out Guid userId, out ActionResult denied)
    {
        userId = Guid.Empty;
        denied = Plugin.Instance?.Configuration.Enabled == true ? StatusCode(StatusCodes.Status403Forbidden) : NotFound();
        return Plugin.Instance?.Configuration.Enabled == true && Guid.TryParse(User.FindFirst("Jellyfin-UserId")?.Value, out userId) && userId != Guid.Empty;
    }

    /// <summary>An EPUB, or an audiobook that Jellyfin has in a library.</summary>
    protected bool TryGetBook(Guid itemId, out BaseItem book, out Guid userId, out ActionResult denied)
    {
        book = null!;
        userId = Guid.Empty;
        denied = NotFound();
        if (Plugin.Instance?.Configuration is not { Enabled: true } config)
        {
            return false;
        }

        // Always act as the signed-in user, so library access and parental limits apply.
        if (!TryGetUser(out userId, out denied))
        {
            return false;
        }

        denied = NotFound();

        // null when the item does not exist OR this user may not see it: both look the same from outside
        var item = Library.GetItemById<BaseItem>(itemId, userId);
        if (item?.Path is null || !System.IO.File.Exists(item.Path))
        {
            return false;
        }

        if (item is AudioBook)
        {
            if (!config.Audiobooks || EpubAudio.TypeOf(item.Path) is null)
            {
                return false;
            }

            if (userManager.GetUserById(userId)?.HasPermission(PermissionKind.EnableMediaPlayback) != true)
            {
                denied = StatusCode(StatusCodes.Status403Forbidden);
                return false;
            }
        }
        else if (!item.Path.EndsWith(".epub", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        book = item;
        return true;
    }

    /// <summary>The narration files of a book: name in the book -> where the bytes are. Null: named, but not to be had.</summary>
    protected IReadOnlyDictionary<string, AudioSource?> Tracks(BaseItem book)
    {
        try
        {
            if (book is AudioBook)
            {
                var file = new FileInfo(book.Path);
                return new Dictionary<string, AudioSource?> { [file.Name] = new(file.FullName, 0, file.Length, EpubAudio.TypeOf(file.Name)!, "audiobook") };
            }

            return EpubAudio.List(book.Path, Plugin.Instance?.Configuration.AudioRoots ?? []);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
        {
            Log.LogWarning(ex, "ReadAlongFin: cannot read {Path}", book.Path);
            return new Dictionary<string, AudioSource?>();
        }
    }

    protected BookFacts FactsOf(BaseItem book) => new(
        Brackets().Replace(book.Name ?? string.Empty, " ").Trim(), // folder names carry an [ASIN]
        Library.GetPeople(book).FirstOrDefault(p => p.Type == PersonKind.Author)?.Name
            ?? (book as AudioBook)?.Artists.FirstOrDefault() ?? string.Empty);
}
