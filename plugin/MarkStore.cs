using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>What identifies a book beyond its item id, so that marks are found again after a file was moved.</summary>
public sealed record BookFacts(string Title, string Author)
{
    public string Key => $"{Plain(Title)}|{Plain(Author)}";

    private static string Plain(string s) => new(s.Normalize(NormalizationForm.FormD).Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
}

/// <summary>
/// Bookmarks, highlights and notes: one small file per user and book, beside the plugin's settings, where
/// backups already look. Each mark is written on its own, so two devices never overwrite each other's work.
/// Fields this version does not know are kept as they came.
/// </summary>
public sealed class MarkStore(string folder, ILogger logger)
{
    public const int MaxMarks = 5000;
    private const int KeepDeletedDays = 180; // a phone that was offline must not bring a deleted mark back
    private static readonly Lock _lock = new();

    private static string? Text(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private string FileOf(Guid user, Guid item) => Path.Combine(folder, user.ToString("N"), $"{item:N}.json");

    /// <summary>All living marks of one user in one book.</summary>
    /// <param name="exists">Whether an item with this id is still in the library: only the marks of one that is gone may be taken over.</param>
    public JsonArray List(Guid user, Guid item, BookFacts facts, Func<Guid, bool> exists)
    {
        lock (_lock)
        {
            if (!File.Exists(FileOf(user, item)))
            {
                Adopt(user, item, facts, exists);
            }

            var living = Marks(Read(user, item)).Where(m => m.Value?["deleted"] is null).Select(m => m.Value!.DeepClone());
            return new JsonArray([.. living]);
        }
    }

    /// <summary>Adds a mark or replaces its older version. Returns what is stored now, or null when the book is full.</summary>
    public JsonNode? Put(Guid user, Guid item, string id, JsonObject mark, BookFacts facts)
    {
        lock (_lock)
        {
            var file = Read(user, item);
            var marks = Marks(file);
            mark = (JsonObject)mark.DeepClone();
            mark["id"] = id;
            mark["updated"] = Stamp(Text(mark["updated"]));
            mark.Remove("deleted");
            if (marks.TryGetPropertyValue(id, out var old) && old is not null)
            {
                var deleted = Text(old["deleted"]);
                if (string.CompareOrdinal(deleted ?? Text(old["updated"]), Text(mark["updated"])) > 0)
                {
                    return old.DeepClone(); // a newer version, or a later deletion, from another device
                }
            }
            else if (marks.Count >= MaxMarks)
            {
                return null;
            }

            marks[id] = mark;
            Write(user, item, file, facts);
            return mark.DeepClone();
        }
    }

    public void Remove(Guid user, Guid item, string id, string? at, BookFacts facts)
    {
        lock (_lock)
        {
            var file = Read(user, item);
            var marks = Marks(file);
            if (!marks.TryGetPropertyValue(id, out var old) || old?["deleted"] is not null || string.CompareOrdinal(Text(old?["updated"]), Stamp(at)) > 0)
            {
                return;
            }

            marks[id] = new JsonObject { ["id"] = id, ["deleted"] = Stamp(at) };
            Write(user, item, file, facts);
        }
    }

    /// <summary>The user was removed from Jellyfin.</summary>
    public void Forget(Guid user)
    {
        lock (_lock)
        {
            var mine = Path.Combine(folder, user.ToString("N"));
            if (Directory.Exists(mine)) { Directory.Delete(mine, true); }
        }
    }

    /// <summary>Everybody's, for good.</summary>
    public void ForgetAll()
    {
        lock (_lock)
        {
            if (Directory.Exists(folder)) { Directory.Delete(folder, true); }
        }
    }

    /// <summary>UTC, always written the same way, so that text order is time order. A clock that runs ahead is corrected.</summary>
    private static string Stamp(string? s)
    {
        var now = DateTime.UtcNow;
        var t = DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var d) && d <= now.AddMinutes(5) ? d : now;
        return t.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
    }

    private static JsonObject Marks(JsonObject file)
    {
        if (file["marks"] is JsonObject m)
        {
            return m;
        }

        m = [];
        file["marks"] = m;
        return m;
    }

    private JsonObject Read(Guid user, Guid item)
    {
        var path = FileOf(user, item);
        if (!File.Exists(path))
        {
            return new JsonObject { ["v"] = 1 };
        }

        try
        {
            return JsonNode.Parse(File.ReadAllBytes(path)) as JsonObject ?? throw new JsonException("not an object");
        }
        catch (JsonException ex)
        {
            // never write over it: somebody's notes may still be readable in there
            var aside = $"{path}.damaged-{DateTime.UtcNow:yyyyMMddHHmmss}";
            File.Move(path, aside, true);
            logger.LogError(ex, "ReadAlongFin: a file with marks is damaged and was set aside as {Path}", aside);
            return new JsonObject { ["v"] = 1 };
        }
    }

    private void Write(Guid user, Guid item, JsonObject file, BookFacts facts)
    {
        var marks = Marks(file);
        var old = DateTime.UtcNow.AddDays(-KeepDeletedDays).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        foreach (var id in marks.Where(m => m.Value?["deleted"] is { } d && string.CompareOrdinal(Text(d), old) < 0).Select(m => m.Key).ToList())
        {
            marks.Remove(id);
        }

        file["book"] = new JsonObject { ["title"] = facts.Title, ["author"] = facts.Author, ["key"] = facts.Key };
        var path = FileOf(user, item);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText($"{path}.partial", file.ToJsonString(WebInjection.Json));
        File.Move($"{path}.partial", path, true);
    }

    /// <summary>A book that was moved or renamed has a new id. Its marks follow by title and author, if the old item is gone.</summary>
    private void Adopt(Guid user, Guid item, BookFacts facts, Func<Guid, bool> exists)
    {
        var mine = Path.GetDirectoryName(FileOf(user, item))!;
        if (facts.Title.Length == 0 || !Directory.Exists(mine))
        {
            return;
        }

        foreach (var path in Directory.EnumerateFiles(mine, "*.json"))
        {
            if (!Guid.TryParse(Path.GetFileNameWithoutExtension(path), out var other) || other == item)
            {
                continue;
            }

            try
            {
                if (Text(JsonNode.Parse(File.ReadAllBytes(path))?["book"]?["key"]) == facts.Key && !exists(other))
                {
                    File.Move(path, FileOf(user, item));
                    logger.LogInformation("ReadAlongFin: marks of {Title} followed the book to its new place", facts.Title);
                    return;
                }
            }
            catch (Exception ex) when (ex is JsonException or IOException)
            {
                logger.LogWarning(ex, "ReadAlongFin: cannot read {Path}", path);
            }
        }
    }

    /// <summary>A plain text file for people: in the order of the book.</summary>
    public static string ToText(JsonArray marks, BookFacts facts)
    {
        static double Num(JsonNode? n) => n is JsonValue v && v.TryGetValue<double>(out var d) ? d : 0;
        static string Text(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s.ReplaceLineEndings(" ").Trim() : string.Empty;
        static string Clock(double s) => $"{(int)s / 3600}:{(int)s / 60 % 60:00}:{(int)s % 60:00}";
        var sorted = marks.OfType<JsonObject>().OrderBy(m => Num(m["spot"]?["fraction"])).ToList();
        var highlights = sorted.Count(m => Text(m["kind"]) == "highlight");
        var b = new StringBuilder();
        b.AppendLine(facts.Title);
        if (facts.Author.Length > 0) { b.AppendLine(facts.Author); }
        b.AppendLine(CultureInfo.InvariantCulture, $"Highlights: {highlights}, bookmarks: {sorted.Count - highlights}, saved on {DateTime.Now:yyyy-MM-dd}");
        foreach (var m in sorted)
        {
            var where = new List<string>();
            if (Text(m["chapter"]) is { Length: > 0 } c) { where.Add(c); }
            if (m["spot"]?["seconds"] is { } s) { where.Add(Clock(Num(s))); } else { where.Add($"{Num(m["spot"]?["fraction"]) * 100:0}%"); }
            b.AppendLine().Append(Text(m["kind"]) == "highlight" ? "Highlight" : "Bookmark").Append(" · ").AppendLine(string.Join(" · ", where));
            if (Text(m["text"]) is { Length: > 0 } t) { b.Append("  “").Append(t.Trim('“', '”', '"')).AppendLine("”"); }
            if (Text(m["note"]) is { Length: > 0 } note) { b.Append("  Note: ").AppendLine(note); }
        }

        return b.ToString();
    }
}
