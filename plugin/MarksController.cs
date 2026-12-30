using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>Bookmarks, highlights and notes. Everybody reaches their own and nobody else's, administrators included.</summary>
[ApiController]
[Route("ReadAlongFin")]
[Authorize]
[Unwritable]
public partial class MarksController(ILibraryManager libraryManager, IUserManager userManager, ILogger<MarksController> logger)
    : BookController(libraryManager, userManager, logger)
{
    private const int MaxBytes = 16 * 1024;

    private MarkStore Store => new(Plugin.Instance!.MarksFolder, Log);

    [GeneratedRegex("^[A-Za-z0-9-]{8,64}$")]
    private static partial Regex MarkId();

    [HttpGet("Items/{itemId:guid}/Marks")]
    public ActionResult List([FromRoute] Guid itemId)
    {
        if (!TryGetBook(itemId, out var book, out var user, out var denied))
        {
            return denied;
        }

        Response.Headers.CacheControl = "no-store";
        return Json(new JsonObject { ["marks"] = Store.List(user, itemId, FactsOf(book), id => Library.GetItemById(id) is not null) });
    }

    [HttpPut("Items/{itemId:guid}/Marks/{markId}")]
    [RequestSizeLimit(MaxBytes)]
    public async Task<ActionResult> Put([FromRoute] Guid itemId, [FromRoute] string markId, CancellationToken cancellationToken)
    {
        if (!TryGetBook(itemId, out var book, out var user, out var denied))
        {
            return denied;
        }

        if (!MarkId().IsMatch(markId))
        {
            return BadRequest();
        }

        JsonObject? mark;
        try
        {
            mark = await JsonNode.ParseAsync(Request.Body, documentOptions: Strict, cancellationToken: cancellationToken).ConfigureAwait(false) as JsonObject;
        }
        catch (Exception ex) when (ex is System.Text.Json.JsonException or BadHttpRequestException)
        {
            return ex is BadHttpRequestException b ? StatusCode(b.StatusCode) : BadRequest();
        }

        if (mark is null || (mark["kind"] as JsonValue)?.TryGetValue<string>(out var kind) != true || kind is not ("bookmark" or "highlight"))
        {
            return BadRequest();
        }

        return Store.Put(user, itemId, markId, mark, FactsOf(book)) is { } stored ? Json(stored) : StatusCode(StatusCodes.Status507InsufficientStorage);
    }

    [HttpDelete("Items/{itemId:guid}/Marks/{markId}")]
    public ActionResult Remove([FromRoute] Guid itemId, [FromRoute] string markId, [FromQuery] string? at)
    {
        if (!TryGetBook(itemId, out var book, out var user, out var denied))
        {
            return denied;
        }

        if (!MarkId().IsMatch(markId))
        {
            return BadRequest();
        }

        Store.Remove(user, itemId, markId, at, FactsOf(book));
        return NoContent();
    }

    /// <summary>All of them as a text file, to keep or print.</summary>
    [HttpGet("Items/{itemId:guid}/Marks/Export")]
    public ActionResult Export([FromRoute] Guid itemId)
    {
        if (!TryGetBook(itemId, out var book, out var user, out var denied))
        {
            return denied;
        }

        var facts = FactsOf(book);
        var text = MarkStore.ToText(Store.List(user, itemId, facts, id => Library.GetItemById(id) is not null), facts);
        var name = string.Concat(facts.Title.Split(Path.GetInvalidFileNameChars())).Trim();
        Response.Headers.CacheControl = "no-store";
        return File(new UTF8Encoding(true).GetPreamble().Concat(Encoding.UTF8.GetBytes(text)).ToArray(), "text/plain; charset=utf-8", $"{(name.Length > 0 ? name : "Book")} - notes.txt");
    }

    /// <summary>What a word means, from the dictionary inside the plugin.</summary>
    [HttpGet("Define")]
    public ActionResult Define([FromQuery] string word)
    {
        if (Plugin.Instance?.Configuration.Enabled != true)
        {
            return NotFound();
        }

        Response.Headers.CacheControl = "private, max-age=86400";
        return Json(new JsonObject { ["found"] = Dictionary.Define(word ?? string.Empty) });
    }

    private static ContentResult Json(JsonNode node) => new() { Content = node.ToJsonString(WebInjection.Json), ContentType = "application/json; charset=utf-8" };
}
