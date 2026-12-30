using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>
/// How long somebody listened and read, which books they finished, and their goals: one file per user, beside the
/// bookmarks. A device always sends its own total for a day, never "five minutes more", so that nothing is counted
/// twice when a message is repeated, and two devices on one day add up.
/// Fields this version does not know are kept as they came.
/// A device keeps its totals of the last days. After "delete my history" the other devices would bring theirs back, so the
/// file remembers their names (chance numbers) and tells each of them once to begin again.
/// </summary>
public sealed class HistoryStore(string folder, ILogger logger)
{
    public const int OldestDay = 60; // days a device may still report about; it may have been without a connection
    private const int Outdated = OldestDay + 10; // after that nothing about a day can change any more
    private const int MaxDevices = 20;
    private const int SameReading = 90; // finishing the same book again within these days is the same reading
    private static readonly Lock _lock = new();

    /// <summary>What a device is told when it has reported its times.</summary>
    public enum Reply
    {
        /// <summary>They are recorded.</summary>
        Taken,

        /// <summary>The history is switched off, perhaps on another device: it can stop counting.</summary>
        Off,

        /// <summary>The history was deleted since: what this device still has must go too.</summary>
        Forget,
    }

    private string FileOf(Guid user) => Path.Combine(folder, $"{user:N}.json");

    /// <summary>What the reader shows: seconds per day, per book, the finished books and the goals.</summary>
    public JsonObject Summary(Guid user)
    {
        lock (_lock)
        {
            var file = Read(user);
            var days = new SortedDictionary<string, (double Listen, double Read)>(StringComparer.Ordinal);
            var books = new Dictionary<string, (JsonObject Row, double Listen, double Read, string Last)>();
            foreach (var (item, node) in Part(file, "time"))
            {
                if (node is not JsonObject t || t["days"] is not JsonObject own)
                {
                    continue;
                }

                double listen = 0, read = 0;
                var last = string.Empty;
                foreach (var (day, devices) in own)
                {
                    var (l, r) = Sum(devices);
                    var had = days.GetValueOrDefault(day);
                    days[day] = (had.Listen + l, had.Read + r);
                    listen += l;
                    read += r;
                    last = string.CompareOrdinal(day, last) > 0 ? day : last;
                }

                // a book that was moved, or one that is there as an audiobook and as a read-along, is one book to its reader
                var key = Text(t["book"]?["key"]) is { Length: > 1 } k ? k : item;
                if (books.TryGetValue(key, out var b))
                {
                    books[key] = (b.Row, b.Listen + listen, b.Read + read, string.CompareOrdinal(b.Last, last) > 0 ? b.Last : last);
                }
                else
                {
                    books[key] = (new JsonObject { ["item"] = item, ["title"] = Text(t["book"]?["title"]), ["author"] = Text(t["book"]?["author"]) }, listen, read, last);
                }
            }

            return new JsonObject
            {
                ["days"] = new JsonObject(days.Select(d => KeyValuePair.Create(d.Key, (JsonNode?)new JsonArray(Math.Round(d.Value.Listen), Math.Round(d.Value.Read))))),
                ["books"] = new JsonArray([.. books.Values.OrderByDescending(b => b.Last, StringComparer.Ordinal).Select(b =>
                {
                    b.Row["listen"] = Math.Round(b.Listen);
                    b.Row["read"] = Math.Round(b.Read);
                    b.Row["last"] = b.Last;
                    return (JsonNode)b.Row;
                })]),
                ["finished"] = new JsonArray([.. Part(file, "finished").Select(f => f.Value).OfType<JsonObject>().Where(f => f["deleted"] is null)
                    .OrderByDescending(f => Text(f["on"]), StringComparer.Ordinal).Select(f => f.DeepClone())]),
                ["goals"] = Part(file, "goals").DeepClone(),
                ["off"] = IsOff(file),
            };
        }
    }

    /// <summary>One device's own totals for some days. The larger number stays: messages can overtake each other.</summary>
    public Reply AddTime(Guid user, Guid item, BookFacts facts, string device, IReadOnlyDictionary<DateOnly, (double Listen, double Read)> days)
    {
        lock (_lock)
        {
            var file = Read(user);
            if (IsOff(file))
            {
                return Reply.Off;
            }

            if (file["gone"] is JsonObject gone && gone.ContainsKey(device))
            {
                return Reply.Forget;
            }

            // a device the server had never heard of may still hold days from before the history was deleted
            days = days.Where(d => string.CompareOrdinal(Name(d.Key), Text(file["cleared"])) >= 0).ToDictionary();
            if (days.Count == 0)
            {
                return Reply.Taken;
            }

            var time = Part(file, "time");
            var key = item.ToString("N");
            if (time[key] is not JsonObject book)
            {
                time[key] = book = [];
            }

            book["book"] = new JsonObject { ["title"] = facts.Title, ["author"] = facts.Author, ["key"] = facts.Key };
            var own = Part(book, "days");
            foreach (var (day, (listen, read)) in days)
            {
                var devices = Part(own, Name(day));
                if (!devices.ContainsKey(device) && devices.Count >= MaxDevices)
                {
                    continue;
                }

                var (l, r) = Pair(devices[device]);
                devices[device] = new JsonArray(Math.Round(Math.Max(l, listen), 1), Math.Round(Math.Max(r, read), 1));
            }

            Write(user, file);
            return Reply.Taken;
        }
    }

    /// <summary>A book was finished. The same reading counts once, and what was taken back does not return by itself.</summary>
    /// <param name="automatic">The reader noticed the end; nobody pressed a button.</param>
    /// <param name="isNew">False: it was on the list already.</param>
    public JsonNode? Finish(Guid user, Guid item, BookFacts facts, DateOnly on, bool automatic, out bool isNew)
    {
        isNew = false;
        lock (_lock)
        {
            var file = Read(user);
            if (automatic && (IsOff(file) || string.CompareOrdinal(Name(on), Text(file["cleared"])) < 0))
            {
                return null;
            }

            var all = Part(file, "finished");
            var id = item.ToString("N");
            var same = all.Select(f => f.Value).OfType<JsonObject>()
                .Where(f => (Text(f["item"]) == id || (facts.Key.Length > 1 && Text(f["key"]) == facts.Key))
                    && DateOnly.TryParseExact(Text(f["on"]), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) && Math.Abs(d.DayNumber - on.DayNumber) < SameReading)
                .ToList();
            if (same.FirstOrDefault(f => f["deleted"] is null) is { } had)
            {
                return had.DeepClone();
            }

            if (automatic && same.Count > 0)
            {
                return null;
            }

            foreach (var f in same)
            {
                all.Remove(Text(f["id"]));
            }

            var mark = Guid.NewGuid().ToString("N");
            var entry = new JsonObject { ["id"] = mark, ["item"] = id, ["key"] = facts.Key, ["title"] = facts.Title, ["author"] = facts.Author, ["on"] = Name(on) };
            all[mark] = entry;
            Write(user, file);
            isNew = true;
            return entry.DeepClone();
        }
    }

    public void Unfinish(Guid user, string id)
    {
        lock (_lock)
        {
            var file = Read(user);
            if (Part(file, "finished")[id] is JsonObject f && f["deleted"] is null)
            {
                f["deleted"] = true;
                Write(user, file);
            }
        }
    }

    /// <summary>Goals (books per year; null takes one away) and whether anything is recorded at all.</summary>
    public void Set(Guid user, IReadOnlyDictionary<int, int?> goals, bool? off)
    {
        lock (_lock)
        {
            var file = Read(user);
            var all = Part(file, "goals");
            foreach (var (year, books) in goals)
            {
                var key = year.ToString(CultureInfo.InvariantCulture);
                if (books is { } n) { all[key] = n; } else { all.Remove(key); }
            }

            if (off is { } o) { file["off"] = o; }
            Write(user, file);
        }
    }

    /// <summary>Everything recorded is deleted. Goals and the switch are settings, and stay.</summary>
    public void Clear(Guid user)
    {
        lock (_lock)
        {
            var file = Read(user);
            var today = DateOnly.FromDateTime(DateTime.UtcNow);
            var gone = Part(file, "gone");
            foreach (var devices in Part(file, "time").Select(t => t.Value?["days"]).OfType<JsonObject>().SelectMany(d => d).Where(d => string.CompareOrdinal(d.Key, Name(today.AddDays(-Outdated))) >= 0).Select(d => d.Value).OfType<JsonObject>())
            {
                foreach (var (device, _) in devices)
                {
                    gone[device] = Name(today);
                }
            }

            file["cleared"] = Name(today.AddDays(-1)); // west of Greenwich it may still be yesterday
            file.Remove("time");
            file.Remove("finished");
            Write(user, file);
            foreach (var aside in Directory.EnumerateFiles(folder, $"{user:N}.json.damaged-*"))
            {
                File.Delete(aside);
            }
        }
    }

    /// <summary>The user was removed from Jellyfin.</summary>
    public void Forget(Guid user)
    {
        lock (_lock)
        {
            if (!Directory.Exists(folder))
            {
                return;
            }

            foreach (var file in Directory.EnumerateFiles(folder, $"{user:N}.json*"))
            {
                File.Delete(file);
            }
        }
    }

    /// <summary>Everybody's, goals too. Devices still hold the last days; each of them is told once to begin again, as after <see cref="Clear"/>.</summary>
    public void ForgetAll()
    {
        lock (_lock)
        {
            foreach (var user in Directory.Exists(folder) ? Directory.EnumerateFiles(folder, "*.json").Select(f => Guid.TryParse(Path.GetFileNameWithoutExtension(f), out var id) ? id : Guid.Empty).Where(id => id != Guid.Empty).ToList() : [])
            {
                Clear(user);
                var file = Read(user);
                file.Remove("goals");
                Write(user, file);
            }
        }
    }

    private static string Name(DateOnly day) => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static bool IsOff(JsonObject file) => file["off"] is JsonValue v && v.TryGetValue<bool>(out var b) && b;

    private static string Text(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : string.Empty;

    private static double Number(JsonNode? n) => n is JsonValue v && v.TryGetValue<double>(out var d) && double.IsFinite(d) ? d : 0;

    private static (double Listen, double Read) Pair(JsonNode? n) => n is JsonArray { Count: >= 2 } a ? (Number(a[0]), Number(a[1])) : (0, 0);

    private static (double Listen, double Read) Sum(JsonNode? devices) =>
        devices is JsonObject o ? o.Select(d => Pair(d.Value)).Aggregate((0d, 0d), (a, b) => (a.Item1 + b.Listen, a.Item2 + b.Read)) : (0, 0);

    private static JsonObject Part(JsonObject file, string name)
    {
        if (file[name] is JsonObject o)
        {
            return o;
        }

        o = [];
        file[name] = o;
        return o;
    }

    private JsonObject Read(Guid user)
    {
        var path = FileOf(user);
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
            var aside = $"{path}.damaged-{DateTime.UtcNow:yyyyMMddHHmmss}";
            File.Move(path, aside, true);
            logger.LogError(ex, "ReadAlongFin: a reading history is damaged and was set aside as {Path}", aside);
            return new JsonObject { ["v"] = 1 };
        }
    }

    private void Write(Guid user, JsonObject file)
    {
        // after two months no device reports about a day any more: one sum is enough
        var old = Name(DateOnly.FromDateTime(DateTime.UtcNow).AddDays(-Outdated));
        foreach (var book in Part(file, "time").Select(t => t.Value).OfType<JsonObject>())
        {
            var days = Part(book, "days");
            foreach (var (day, devices) in days.Where(d => string.CompareOrdinal(d.Key, old) < 0 && d.Value is JsonObject { Count: > 1 }).ToList())
            {
                var (l, r) = Sum(devices);
                days[day] = new JsonObject { ["all"] = new JsonArray(Math.Round(l, 1), Math.Round(r, 1)) };
            }
        }

        if (file["gone"] is JsonObject gone)
        {
            foreach (var device in gone.Where(g => string.CompareOrdinal(Text(g.Value), old) < 0).Select(g => g.Key).ToList()) { gone.Remove(device); }
            if (gone.Count == 0) { file.Remove("gone"); }
        }

        var path = FileOf(user);
        Directory.CreateDirectory(folder);
        File.WriteAllText($"{path}.partial", file.ToJsonString(WebInjection.Json));
        File.Move($"{path}.partial", path, true);
    }
}
