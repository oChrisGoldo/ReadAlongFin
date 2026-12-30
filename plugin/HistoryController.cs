using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>Reading history and goals. As with bookmarks, everybody reaches their own and nobody else's.</summary>
[ApiController]
[Route("ReadAlongFin")]
[Authorize]
[Unwritable]
public partial class HistoryController(ILibraryManager libraryManager, IUserManager userManager, ILogger<HistoryController> logger)
    : BookController(libraryManager, userManager, logger)
{
    private const int MaxBytes = 16 * 1024;

    private HistoryStore Store => new(Plugin.Instance!.HistoryFolder, Log);

    [GeneratedRegex("^[a-z0-9]{8,32}$")]
    private static partial Regex Id();

    [HttpGet("History")]
    public ActionResult Get()
    {
        if (!TryGetUser(out var user, out var denied))
        {
            return denied;
        }

        Response.Headers.CacheControl = "no-store";
        return Json(Store.Summary(user));
    }

    /// <summary>{ goals: { "2027": 24 or null }, off: true or false }; what is left out stays as it is.</summary>
    [HttpPut("History")]
    [RequestSizeLimit(MaxBytes)]
    public async Task<ActionResult> Set(CancellationToken cancellationToken)
    {
        if (!TryGetUser(out var user, out var denied))
        {
            return denied;
        }

        var (body, refused) = await Body(cancellationToken).ConfigureAwait(false);
        if (body is null)
        {
            return refused!;
        }

        var goals = new Dictionary<int, int?>();
        if (body["goals"] is JsonObject all)
        {
            foreach (var (year, n) in all)
            {
                int? books = n is null ? null : n is JsonValue v && v.TryGetValue<int>(out var i) ? i : -1;
                if (goals.Count >= 50 || !int.TryParse(year, NumberStyles.None, CultureInfo.InvariantCulture, out var y) || y is < 2000 or > 2200 || books is < 1 or > 9999)
                {
                    return BadRequest();
                }

                goals[y] = books;
            }
        }

        bool? off = body["off"] is JsonValue o && o.TryGetValue<bool>(out var b) ? b : null;
        Store.Set(user, goals, off);
        return Json(Store.Summary(user));
    }

    [HttpDelete("History")]
    public ActionResult Clear()
    {
        if (!TryGetUser(out var user, out var denied))
        {
            return denied;
        }

        Store.Clear(user);
        return NoContent();
    }

    [HttpDelete("History/Finished/{id}")]
    public ActionResult Unfinish([FromRoute] string id)
    {
        if (!TryGetUser(out var user, out var denied))
        {
            return denied;
        }

        if (!Id().IsMatch(id))
        {
            return BadRequest();
        }

        Store.Unfinish(user, id);
        return NoContent();
    }

    /// <summary>{ device: "…", days: { "2026-12-29": [seconds listened, seconds read] } }: this device's totals for this book.</summary>
    [HttpPut("Items/{itemId:guid}/Time")]
    [RequestSizeLimit(MaxBytes)]
    public async Task<ActionResult> AddTime([FromRoute] Guid itemId, CancellationToken cancellationToken)
    {
        if (!TryGetBook(itemId, out var book, out var user, out var denied))
        {
            return denied;
        }

        var (body, refused) = await Body(cancellationToken).ConfigureAwait(false);
        if (body is null)
        {
            return refused!;
        }

        if ((body["device"] as JsonValue)?.TryGetValue<string>(out var device) != true || !Id().IsMatch(device!) || body["days"] is not JsonObject all || all.Count > HistoryStore.OldestDay)
        {
            return BadRequest();
        }

        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var days = new Dictionary<DateOnly, (double, double)>();
        foreach (var (name, pair) in all)
        {
            if (!TryDay(name, out var day) || pair is not JsonArray { Count: 2 } p || Seconds(p[0]) is not { } listen || Seconds(p[1]) is not { } read)
            {
                return BadRequest();
            }

            // the date is the device's own: it can be a day ahead of the server's
            if (day.DayNumber <= today.DayNumber + 1 && day.DayNumber >= today.DayNumber - HistoryStore.OldestDay)
            {
                days[day] = (listen, read);
            }
        }

        return Store.AddTime(user, itemId, FactsOf(book), device!, days) switch
        {
            HistoryStore.Reply.Off => Json(new JsonObject { ["off"] = true }),
            HistoryStore.Reply.Forget => Json(new JsonObject { ["forget"] = true }),
            _ => NoContent(),
        };
    }

    /// <summary>{ on: "2026-12-29", auto: true or false }</summary>
    [HttpPut("Items/{itemId:guid}/Finished")]
    [RequestSizeLimit(MaxBytes)]
    public async Task<ActionResult> Finish([FromRoute] Guid itemId, CancellationToken cancellationToken)
    {
        if (!TryGetBook(itemId, out var book, out var user, out var denied))
        {
            return denied;
        }

        var (body, refused) = await Body(cancellationToken).ConfigureAwait(false);
        if (body is null)
        {
            return refused!;
        }

        if ((body["on"] as JsonValue)?.TryGetValue<string>(out var on) != true || !TryDay(on, out var day) || day.DayNumber > DateOnly.FromDateTime(DateTime.UtcNow).DayNumber + 1 || day.Year < 1950)
        {
            return BadRequest();
        }

        var automatic = body["auto"] is JsonValue a && a.TryGetValue<bool>(out var b) && b;
        var entry = Store.Finish(user, itemId, FactsOf(book), day, automatic, out var isNew);
        return Json(new JsonObject { ["finished"] = entry, ["isNew"] = isNew });
    }

    private static bool TryDay(string? s, out DateOnly day) => DateOnly.TryParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out day);

    private static double? Seconds(JsonNode? n) => n is JsonValue v && v.TryGetValue<double>(out var d) && d is >= 0 and <= 90000 ? d : null; // a day of 25 hours

    private async Task<(JsonObject? Body, ActionResult? Refused)> Body(CancellationToken cancellationToken)
    {
        try
        {
            return await JsonNode.ParseAsync(Request.Body, documentOptions: Strict, cancellationToken: cancellationToken).ConfigureAwait(false) is JsonObject o ? (o, null) : (null, BadRequest());
        }
        catch (Exception ex) when (ex is System.Text.Json.JsonException or BadHttpRequestException)
        {
            return (null, ex is BadHttpRequestException b ? StatusCode(b.StatusCode) : BadRequest());
        }
    }

    private static ContentResult Json(JsonNode node) => new() { Content = node.ToJsonString(WebInjection.Json), ContentType = "application/json; charset=utf-8" };
}
