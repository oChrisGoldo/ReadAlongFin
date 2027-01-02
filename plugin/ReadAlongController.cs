using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using MediaBrowser.Controller.MediaEncoding;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;
using Microsoft.Net.Http.Headers;

namespace ReadAlongFin;

[ApiController]
[Route("ReadAlongFin")]
public partial class ReadAlongController(ILibraryManager libraryManager, IUserManager userManager, IMediaEncoder mediaEncoder, ILogger<ReadAlongController> logger)
    : BookController(libraryManager, userManager, logger)
{
    private static readonly Lazy<byte[]> _bundle = new(() => System.Text.Encoding.UTF8.GetBytes(WebInjection.ReadResource("readalongfin.js")));

    /// <summary>The reader itself. It holds no private data, and the login page has to be able to load it.</summary>
    [HttpGet("Client/readalongfin.js")]
    [AllowAnonymous]
    public ActionResult Client([FromQuery] string? v)
    {
        // a versioned address never changes; without a version always revalidate
        Response.Headers.CacheControl = v == WebInjection.BundleVersion ? "public, max-age=31536000, immutable" : "no-cache";
        Response.Headers.XContentTypeOptions = "nosniff";
        return File(_bundle.Value, "text/javascript; charset=utf-8", null, new EntityTagHeaderValue($"\"{WebInjection.BundleVersion}\""));
    }

    /// <summary>A reading font. Pages ask for fonts without saying who they are, and there is nothing private in one.</summary>
    [HttpGet("Client/fonts/{name}.woff2")]
    [AllowAnonymous]
    public ActionResult Font([FromRoute] string name)
    {
        // looked up among the plugin's own resources; never a path
        var font = typeof(ReadAlongController).Assembly.GetManifestResourceStream($"font.{name}.woff2");
        if (font is null)
        {
            return NotFound();
        }

        Response.Headers.CacheControl = "public, max-age=31536000, immutable";
        Response.Headers.XContentTypeOptions = "nosniff";
        return File(font, "font/woff2");
    }

    /// <summary>Which narration files this book needs and whether each can be streamed.</summary>
    [HttpGet("Items/{itemId:guid}/Info")]
    [Authorize]
    public ActionResult Info([FromRoute] Guid itemId)
    {
        if (!TryGetBook(itemId, out var book, out var userId, out var denied))
        {
            return denied;
        }

        var may = MayListen(userId);
        Response.Headers.CacheControl = "no-store";
        return new JsonResult(new
        {
            version = typeof(ReadAlongController).Assembly.GetName().Version?.ToString(),
            tracks = Tracks(book).ToDictionary(t => t.Key, t => new { available = may && t.Value is not null, bytes = t.Value?.Length ?? 0, kind = t.Value?.Kind }),
        });
    }

    /// <summary>
    /// Cuts one narration file at (about) these seconds and says exactly where each part begins, so that the
    /// reader can fetch a chapter with a small index instead of the whole book with a big one.
    /// An empty list means: this file is served whole.
    /// </summary>
    [HttpGet("Items/{itemId:guid}/Parts")]
    [Authorize]
    public ActionResult Parts([FromRoute] Guid itemId, [FromQuery] string path, [FromQuery] string? cuts, [FromQuery] string? free)
    {
        if (!TryGetTrack(itemId, path, out var book, out var a, out var denied))
        {
            return denied;
        }

        if (Numbers(cuts) is not { } at)
        {
            return BadRequest();
        }

        Response.Headers.CacheControl = "no-store";
        var index = AudioIndexes.Of(a, Log);
        if (index is null)
        {
            return new JsonResult(new { parts = Array.Empty<object>() });
        }

        // A read-along is cut between two sentences, which its timings give. In a long chapter of an audiobook the reader can
        // only name round numbers: those are moved into the last pause before them, so that no word is torn.
        var asked = at.Where(s => s > 0 && s < index.Seconds).Select(index.FrameAt).ToList();
        if (book is AudioBook && Numbers(free) is { Count: > 0 } anywhere)
        {
            var moved = Pauses.Before(a.FilePath, AudioIndexes.TagOf(a), index, anywhere.Where(s => s < index.Seconds).Select(index.FrameAt).Distinct().ToList(), mediaEncoder.EncoderPath);
            asked = asked.ConvertAll(f => moved.GetValueOrDefault(f, f));
        }

        var frames = asked.Append(0).Distinct().Order().ToList();
        return new JsonResult(new
        {
            v = AudioIndexes.TagOf(a),
            parts = frames.Select((f, i) =>
            {
                var next = i + 1 < frames.Count ? frames[i + 1] : index.Frames;
                return new { a = f, b = next, from = Math.Round(index.TimeOf(f), 6), to = Math.Round(index.TimeOf(next), 6) };
            }),
        });
    }

    /// <summary>
    /// The pauses in one narration file, for "skip silence". The first question starts the search; until it has ended the
    /// answer says how far it is.
    /// </summary>
    [HttpGet("Items/{itemId:guid}/Silences")]
    [Authorize]
    public ActionResult PausesOf([FromRoute] Guid itemId, [FromQuery] string path)
    {
        if (!TryGetTrack(itemId, path, out var book, out var a, out var denied))
        {
            return denied;
        }

        // narration inside an EPUB is a stretch of that file; ffmpeg can be told so
        var file = a.Offset == 0 && a.Length == new FileInfo(a.FilePath).Length ? a.FilePath : FormattableString.Invariant($"subfile,,start,{a.Offset},end,{a.Offset + a.Length},,:{a.FilePath}");
        var seconds = AudioIndexes.Of(a, Log)?.Seconds ?? (book.RunTimeTicks ?? 0) / (double)TimeSpan.TicksPerSecond;
        Response.Headers.CacheControl = "no-store";
        return Silences.Of(file, AudioIndexes.TagOf(a), seconds, Plugin.Instance!.SilencesFolder, mediaEncoder.EncoderPath) is not { } s
            ? StatusCode(StatusCodes.Status422UnprocessableEntity)
            : new JsonResult(new { ready = s.Ready, progress = Math.Round(s.Progress, 2), silences = s.Found });
    }

    /// <summary>"0,12.5,300" as numbers; null when it is something else.</summary>
    private static List<double>? Numbers(string? list)
    {
        var all = new List<double>();
        foreach (var s in (list ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            if (all.Count >= 2000 || !double.TryParse(s, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var v) || !double.IsFinite(v))
            {
                return null;
            }

            all.Add(v);
        }

        return all;
    }

    /// <summary>One narration file, or frames a to b of it, by HTTP range.</summary>
    [HttpGet("Items/{itemId:guid}/Audio")]
    [HttpHead("Items/{itemId:guid}/Audio")]
    [Authorize]
    public ActionResult Audio([FromRoute] Guid itemId, [FromQuery] string path, [FromQuery] int? a, [FromQuery] int? b, [FromQuery] string? v)
    {
        if (!TryGetTrack(itemId, path, out _, out var audio, out var denied))
        {
            return denied;
        }

        var modified = new FileInfo(audio.FilePath).LastWriteTimeUtc;
        var tag = AudioIndexes.TagOf(audio);
        if (!string.IsNullOrEmpty(v) && v != tag)
        {
            return NotFound(); // the file was replaced since it was cut up; the reader asks again
        }

        Response.Headers.CacheControl = "private, max-age=3600";
        Response.Headers.XContentTypeOptions = "nosniff";
        if (a is null && b is null)
        {
            return File(new WindowStream(EpubAudio.Open(audio.FilePath), audio.Offset, audio.Length), audio.ContentType, modified, new EntityTagHeaderValue($"\"{tag}\""), enableRangeProcessing: true);
        }

        if (AudioIndexes.Of(audio, Log)?.Cut(a ?? -1, b ?? -1) is not { } cut)
        {
            return NotFound();
        }

        return File(
            new WindowStream(EpubAudio.Open(audio.FilePath), audio.Offset + cut.Start, cut.Length, cut.Head),
            audio.ContentType,
            modified,
            new EntityTagHeaderValue($"\"{tag}-{a:x}-{b:x}\""),
            enableRangeProcessing: true);
    }

    /// <summary>What keeps the reader from working, for the plugin's page. Administrators only.</summary>
    [HttpGet("Setup")]
    [Authorize(Policy = MediaBrowser.Common.Api.Policies.RequiresElevation)]
    public ActionResult Setup()
    {
        Response.Headers.CacheControl = "no-store";
        return new JsonResult(new
        {
            version = typeof(ReadAlongController).Assembly.GetName().Version?.ToString(),
            fileTransformation = WebInjection.Found,
            inPages = WebInjection.Registered,
            missing = (Plugin.Instance?.Configuration.AudioRoots ?? []).Where(r => !string.IsNullOrWhiteSpace(r) && !Directory.Exists(r)),
        });
    }

    /// <summary>What the workflow has made, is making and is missing, and what was decided here but not yet done. Administrators only.</summary>
    [HttpGet("Status")]
    [Authorize(Policy = MediaBrowser.Common.Api.Policies.RequiresElevation)]
    public async Task<ActionResult> Status(CancellationToken cancellationToken)
    {
        if (StatusFile() is not { } file || await ReadStatus(file, cancellationToken).ConfigureAwait(false) is not { } status)
        {
            return NotFound();
        }

        var decided = new JsonObject();
        try
        {
            foreach (var f in new DirectoryInfo(DecisionsOf(file)) is { Exists: true } d ? d.EnumerateFiles("*.json").Where(f => BookKey().IsMatch(Path.GetFileNameWithoutExtension(f.Name)) && f.Length < 10_000).Take(1000) : [])
            {
                decided[Path.GetFileNameWithoutExtension(f.Name)] = JsonNode.Parse(await System.IO.File.ReadAllTextAsync(f.FullName, cancellationToken).ConfigureAwait(false))?["action"]?.DeepClone();
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException)
        {
            Log.LogDebug(ex, "ReadAlongFin: a decision was being picked up"); // the workflow deletes them when they are done
        }

        status["decided"] = decided;
        Response.Headers.CacheControl = "no-store";
        return new ContentResult { Content = status.ToJsonString(), ContentType = "application/json; charset=utf-8" };
    }

    /// <summary>What an administrator decides about a book that the workflow holds back. It is left for the workflow as a file beside its status.json.</summary>
    /// <param name="book">The key of the book in status.json.</param>
    /// <param name="choice">One of those that status.json offers for this book.</param>
    [HttpPost("Status/{book}/{choice}")]
    [Authorize(Policy = MediaBrowser.Common.Api.Policies.RequiresElevation)]
    public async Task<ActionResult> Decide([FromRoute] string book, [FromRoute] string choice, CancellationToken cancellationToken)
    {
        // the key becomes the name of a file: twelve hexadecimal digits, and nothing else
        if (!BookKey().IsMatch(book) || StatusFile() is not { } file || await ReadStatus(file, cancellationToken).ConfigureAwait(false) is not { } status)
        {
            return NotFound();
        }

        try
        {
            if ((status["books"] as JsonArray)?.FirstOrDefault(b => (string?)b?["id"] == book)?["can"] is not JsonArray can || !can.Any(c => (string?)c == choice))
            {
                return Conflict(); // the workflow has been at it meanwhile
            }
        }
        catch (InvalidOperationException)
        {
            return NotFound(); // not written by the workflow
        }

        return Written(() =>
        {
            var folder = Directory.CreateDirectory(DecisionsOf(file)).FullName;
            var partial = Path.Combine(folder, $"{Guid.NewGuid():N}.partial");
            System.IO.File.WriteAllText(partial, new JsonObject { ["action"] = choice, ["at"] = DateTime.UtcNow.ToString("O") }.ToJsonString());
            System.IO.File.Move(partial, Path.Combine(folder, $"{book}.json"), true); // the workflow only ever sees the whole file
        });
    }

    /// <summary>Takes a decision back before the workflow has seen it.</summary>
    [HttpDelete("Status/{book}")]
    [Authorize(Policy = MediaBrowser.Common.Api.Policies.RequiresElevation)]
    public ActionResult Undecide([FromRoute] string book)
        => BookKey().IsMatch(book) && StatusFile() is { } file && Directory.Exists(DecisionsOf(file)) ? Written(() => System.IO.File.Delete(Path.Combine(DecisionsOf(file), $"{book}.json"))) : NotFound();

    [GeneratedRegex("^[0-9a-f]{12}\\z")]
    private static partial Regex BookKey();

    private static string DecisionsOf(string statusFile) => Path.Combine(Path.GetDirectoryName(statusFile)!, "decisions");

    /// <summary>The setting names one kind of file only, so it cannot be used to read others.</summary>
    private static string? StatusFile()
        => Plugin.Instance?.Configuration.WorkflowStatus is { Length: > 0 } file && Path.IsPathFullyQualified(file)
            && string.Equals(Path.GetFileName(file), "status.json", StringComparison.OrdinalIgnoreCase)
            && new FileInfo(file) is { Exists: true, Length: <= 5_000_000 } ? file : null;

    private async Task<JsonObject?> ReadStatus(string file, CancellationToken cancellationToken)
    {
        try
        {
            using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return await JsonNode.ParseAsync(stream, documentOptions: Strict, cancellationToken: cancellationToken).ConfigureAwait(false) as JsonObject;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            Log.LogWarning(ex, "ReadAlongFin: cannot read the workflow status");
            return null;
        }
    }

    private StatusCodeResult Written(Action write)
    {
        try
        {
            write();
            return NoContent();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            Log.LogError("ReadAlongFin: the decision could not be written ({Error}). Jellyfin needs to be allowed to write into the work folder of the book maker.", ex.Message);
            return StatusCode(StatusCodes.Status503ServiceUnavailable);
        }
    }
}
