using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldTV.ReadAlong;

/// <summary>A series and the place of a book in it. Number is null when nobody says. Several books in one ("1-6") reach until 6.</summary>
public sealed record SeriesPlace(string Name, decimal? Number, decimal? Until)
{
    public SeriesPlace(string name, decimal? number)
        : this(name, number, number)
    {
    }

    public SeriesPlace(string name, string? numbers)
        : this(name, SeriesTags.NumbersOf(numbers).Cast<decimal?>().FirstOrDefault(), SeriesTags.NumbersOf(numbers).Cast<decimal?>().LastOrDefault())
    {
    }
}

/// <summary>
/// What an audiobook file (.m4b, .m4a) says about its series. Jellyfin does not read these fields. Three ways are in use:
/// SERIES and SERIES-PART (Audiobookshelf, the Audible scripts for Mp3tag), Apple's "movement", and a grouping such as
/// "The Witcher, Book #3". Only the list of tags is read, a few KB, not the index of the sound.
/// </summary>
public static partial class SeriesTags
{
    private const int MaxText = 1000;
    private static readonly ConcurrentDictionary<string, (long Length, DateTime Changed, SeriesPlace? Place)> _known = new(StringComparer.OrdinalIgnoreCase);

    [GeneratedRegex(@"^\s*(.+?)\s*,?\s+(?:Book|Bk\.?|Volume|Vol\.?|Part)\s*#?\s*(\d+(?:\.\d+)?)?\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex Grouping();

    [GeneratedRegex(@"\d+(?:\.\d+)?")]
    private static partial Regex Number();

    public static SeriesPlace? Of(string path)
    {
        try
        {
            var file = new FileInfo(path);
            if (_known.TryGetValue(path, out var k) && k.Length == file.Length && k.Changed == file.LastWriteTimeUtc)
            {
                return k.Place;
            }

            using var s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 4096);
            var place = Read(s);
            if (_known.Count > 20000) { _known.Clear(); }
            _known[path] = (file.Length, file.LastWriteTimeUtc, place);
            return place;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    /// <summary>"3", "3.5" and "1-3" (three books in one).</summary>
    internal static List<decimal> NumbersOf(string? s) => [.. Number().Matches(s ?? string.Empty).Take(2)
        .Select(m => decimal.TryParse(m.Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var n) ? n : 0)];

    public static SeriesPlace? Read(Stream file)
    {
        try
        {
            string? series = null, part = null, movement = null, index = null, group = null;
            foreach (var tag in Path(file, ["moov", "udta", "meta", "ilst"]).SelectMany(l => Boxes(file, l.At, l.End)))
            {
                switch (tag.Name)
                {
                    case "----":
                        var (name, value) = Own(file, tag);
                        if (name.Equals("SERIES", StringComparison.OrdinalIgnoreCase)) { series ??= value; }
                        else if (name.Equals("SERIES-PART", StringComparison.OrdinalIgnoreCase) || name.Equals("SERIES_PART", StringComparison.OrdinalIgnoreCase)) { part ??= value; }
                        break;
                    case "\u00a9mvn": movement ??= Data(file, tag); break;
                    case "\u00a9mvi": index ??= Data(file, tag); break;
                    case "\u00a9grp": group ??= Data(file, tag); break;
                }
            }

            if (!string.IsNullOrWhiteSpace(series)) { return new SeriesPlace(series.Trim(), string.IsNullOrWhiteSpace(part) ? index : part); }
            if (!string.IsNullOrWhiteSpace(movement)) { return new SeriesPlace(movement.Trim(), index); }
            return Grouping().Match(group ?? string.Empty) is { Success: true } g ? new SeriesPlace(g.Groups[1].Value, g.Groups[2].Value) : null;
        }
        catch (Exception ex) when (ex is InvalidDataException or EndOfStreamException or ArgumentException)
        {
            return null; // damaged or another kind of file
        }
    }

    private static IEnumerable<(string Name, long At, long End)> Path(Stream file, string[] names)
    {
        (long At, long End) here = (0, file.Length);
        foreach (var name in names)
        {
            // "meta" has four bytes before its content in most files, and none in some
            var from = here.At;
            if (name == "ilst" && !Boxes(file, from, here.End).Any(b => b.Name == "hdlr")) { from += 4; }
            var found = Boxes(file, from, here.End).FirstOrDefault(b => b.Name == name);
            if (found.Name is null) { yield break; }
            here = (found.At, found.End);
        }

        yield return (names[^1], here.At, here.End);
    }

    private static List<(string Name, long At, long End)> Boxes(Stream file, long from, long to)
    {
        var all = new List<(string, long, long)>();
        var h = new byte[16];
        for (var at = from; at + 8 <= to && all.Count < 5000;)
        {
            file.Position = at;
            file.ReadExactly(h, 0, (int)Math.Min(16, to - at));
            long size = BinaryPrimitives.ReadUInt32BigEndian(h);
            var head = 8;
            if (size == 1 && to - at >= 16) { size = BinaryPrimitives.ReadInt64BigEndian(h.AsSpan(8)); head = 16; }
            else if (size == 0) { size = to - at; }
            if (size < head || at + size > to) { break; }
            all.Add((Encoding.Latin1.GetString(h, 4, 4), at + head, at + size));
            at += size;
        }

        return all;
    }

    private static (string Name, string Value) Own(Stream file, (string Name, long At, long End) tag)
    {
        var parts = Boxes(file, tag.At, tag.End);
        var name = parts.FirstOrDefault(p => p.Name == "name");
        return name.Name is null ? (string.Empty, string.Empty) : (Text(file, name.At + 4, name.End), Data(file, tag));
    }

    private static string Data(Stream file, (string Name, long At, long End) tag)
    {
        var data = Boxes(file, tag.At, tag.End).FirstOrDefault(p => p.Name == "data");
        if (data.Name is null || data.End - data.At < 8) { return string.Empty; }
        file.Position = data.At;
        var h = new byte[8];
        file.ReadExactly(h);
        var kind = BinaryPrimitives.ReadUInt32BigEndian(h) & 0xFFFFFF;
        if (kind == 1) { return Text(file, data.At + 8, data.End); }
        var n = 0L; // a whole number
        for (var i = data.At + 8; i < Math.Min(data.End, data.At + 16); i++) { n = (n << 8) | (uint)file.ReadByte(); }
        return n.ToString(CultureInfo.InvariantCulture);
    }

    private static string Text(Stream file, long from, long to)
    {
        var b = new byte[(int)Math.Clamp(to - from, 0, MaxText)];
        file.Position = from;
        file.ReadExactly(b);
        return Encoding.UTF8.GetString(b).TrimEnd('\0');
    }
}
