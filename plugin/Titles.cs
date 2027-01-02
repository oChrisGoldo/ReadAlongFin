using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace ReadAlongFin;

/// <summary>What a book can exist as. The order is that of the symbols below a cover.</summary>
public enum BookFormat
{
    Text = 0,
    Audio = 1,
    ReadAlong = 2,
}

/// <summary>One file of a book. Folder: the way to it from the library's own folder, which two libraries of the same order have in common.</summary>
/// <param name="Library">The library it is shown in.</param>
/// <param name="Voice">Of a read-along: the audiobook files it speaks with.</param>
/// <param name="Authors">Asked only when a title alone would decide.</param>
public sealed record BookFile(Guid Id, BookFormat Format, string Name, string Path, string Folder, Guid Library, IReadOnlyList<string> Voice, Func<IReadOnlyList<string>> Authors);

/// <summary>Everything there is of one book: at most one audiobook, and what belongs to it.</summary>
public sealed class Title
{
    public List<BookFile> Files { get; } = [];

    public BookFile? Of(BookFormat f) => Files.FirstOrDefault(b => b.Format == f);

    /// <summary>The one that stands for the book in a library: a read-along has everything in it, a recording the most.</summary>
    public BookFile? FaceIn(Guid library) => Files.Where(b => b.Library == library).MaxBy(b => (int)b.Format);
}

/// <summary>
/// Which files are the same book. Nothing is guessed from similar names: a wrong match would hide a book. In this order:
///  1. a read-along names the recording it speaks with;
///  2. an EPUB lies in the folder of the recording, or in the folder of the same name in another library;
///  3. both folders end in the same [ASIN or ISBN];
///  4. the same title, and an author in common.
/// </summary>
public static partial class Titles
{
    [GeneratedRegex(@"\[([A-Z0-9]{10}|\d{13})\]\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex Number();

    [GeneratedRegex(@"\[[^\]]*\]|\([^)]*\)")]
    private static partial Regex Bracketed();

    // "The Butcher's Masquerade: Dungeon Crawler Carl Book 5"; but "Blood of Elves: Booktrack Edition" is another recording
    [GeneratedRegex(@"^(.{3,}?)\s*[:꞉]\s.*\b(?:book|volume|vol\.?|part)\s*#?\s*\d+\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex InSeries();

    [GeneratedRegex(@"\s*\[(?:[A-Z0-9]{10}|\d{13}|NOREALASIN)\]\s*$")]
    private static partial Regex Tail();

    /// <summary>A PDF can stand for the EPUB of a book, but only by its own name: shops put one with maps and tables into the folder of a recording.</summary>
    public static bool IsPdf(string path) => path.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase);

    public static List<Title> Group(IEnumerable<BookFile> files)
    {
        var all = files.ToList();
        List<Title> titles = [];
        Dictionary<string, Title> byPath = new(StringComparer.OrdinalIgnoreCase), byFolder = new(StringComparer.OrdinalIgnoreCase), byNumber = new(StringComparer.OrdinalIgnoreCase);
        Dictionary<string, List<Title>> byName = [];

        void Put(Title t, BookFile f)
        {
            t.Files.Add(f);
            byName.TryAdd(Plain(f.Name), []);
            if (!byName[Plain(f.Name)].Contains(t)) { byName[Plain(f.Name)].Add(t); }
        }

        foreach (var a in all.Where(f => f.Format == BookFormat.Audio))
        {
            var t = new Title();
            titles.Add(t);
            Put(t, a);
            byPath[a.Path] = t;
            // several recordings in one folder: then the folder says nothing
            foreach (var (key, index) in new[] { (a.Folder, byFolder), (Beside(a.Path), byFolder), (NumberOf(a.Folder), byNumber) })
            {
                if (key.Length > 0) { index[key] = index.TryGetValue(key, out var had) && had != t ? null! : t; }
            }
        }

        // the best kind first: an EPUB may have to find a book that exists only as a read-along
        foreach (var f in all.Where(f => f.Format != BookFormat.Audio).OrderByDescending(f => (int)f.Format).ThenBy(f => IsPdf(f.Path)))
        {
            if (IsPdf(f.Path))
            {
                // one that belongs to nothing stays what it was: a file that Jellyfin opens by itself
                var near = byFolder.GetValueOrDefault(f.Folder) ?? byFolder.GetValueOrDefault(Beside(f.Path));
                var same = byName.GetValueOrDefault(Plain(f.Name));
                if ((near is not null && same?.Contains(near) == true ? near : same?.FirstOrDefault(x => SameAuthor(x, f))) is { } book) { Put(book, f); }
                continue;
            }

            var t = f.Voice.Select(v => byPath.GetValueOrDefault(v)).FirstOrDefault(x => x is not null)
                ?? byFolder.GetValueOrDefault(f.Folder) ?? byFolder.GetValueOrDefault(Beside(f.Path))
                ?? (NumberOf(f.Folder) is { Length: > 0 } n ? byNumber.GetValueOrDefault(n) : null)
                ?? byName.GetValueOrDefault(Plain(f.Name))?.FirstOrDefault(x => SameAuthor(x, f));
            if (t is null) { titles.Add(t = new Title()); }
            Put(t, f);
        }

        return titles;
    }

    /// <summary>What a list need not show, because another file of the same book in the same library is shown.</summary>
    public static HashSet<Guid> Doubles(IEnumerable<Title> titles) => [.. titles.Where(t => t.Files.Count > 1)
        .SelectMany(t => t.Files.Where(f => t.FaceIn(f.Library) != f).Select(f => f.Id))];

    /// <summary>"Hell Divers II_ Ghosts [B01M0RXA2W]", as download tools name folders: "Hell Divers II: Ghosts".</summary>
    public static string Tidy(string name) => Tail().Replace(name, string.Empty).Replace("_ ", ": ", StringComparison.Ordinal).Trim();

    private static bool SameAuthor(Title t, BookFile f)
    {
        HashSet<string> mine = [.. f.Authors().SelectMany(Words)], theirs = [.. t.Files.SelectMany(x => x.Authors()).SelectMany(Words)];
        return mine.Overlaps(theirs);
    }

    private static IEnumerable<string> Words(string author) => Flat(author).Split(' ', StringSplitOptions.RemoveEmptyEntries).Where(w => w.Length > 2);

    private static string Beside(string path) => System.IO.Path.GetDirectoryName(path) ?? string.Empty;

    private static string NumberOf(string folder) => Number().Match(folder) is { Success: true } m ? m.Groups[1].Value : string.Empty;

    internal static string Plain(string name)
    {
        var s = Bracketed().Replace(Tidy(name), " ").Trim();
        if (InSeries().Match(s) is { Success: true } m) { s = m.Groups[1].Value; }
        var words = Flat(s).Split(' ', StringSplitOptions.RemoveEmptyEntries).AsEnumerable();
        if (words.FirstOrDefault() is "the" or "a" or "an") { words = words.Skip(1); }
        return string.Join(' ', words);
    }

    private static string Flat(string s) => new string([.. s.Normalize(NormalizationForm.FormD)
        .Where(c => CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark && c is not ('\'' or '’'))
        .Select(c => char.IsLetterOrDigit(c) ? char.ToLowerInvariant(c) : ' ')]);
}
