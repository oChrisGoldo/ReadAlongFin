using System.Globalization;
using GoldTV.ReadAlong;

/// <summary>What the plugin reads about series out of a collection: dotnet run --project test/cuts -- folder series [list from ffprobe]</summary>
internal static class SeriesReport
{
    public static void Run(string[] files, string? expected)
    {
        var want = expected is null ? null : File.ReadAllLines(expected).Select(l => l.TrimStart('\ufeff').Split('|')).Where(p => p.Length >= 3).ToDictionary(p => p[0], p => (Name: p[1].Trim(), Part: p[2].Trim()));
        var watch = System.Diagnostics.Stopwatch.StartNew();
        int named = 0, numbered = 0, wrong = 0;
        foreach (var f in files)
        {
            var p = SeriesTags.Of(f);
            if (p is not null) { named++; }
            if (p?.Number is not null) { numbered++; }
            if (want?.FirstOrDefault(w => f.EndsWith(w.Key, StringComparison.OrdinalIgnoreCase)) is { Key: not null } w)
            {
                var number = p?.Number is null ? string.Empty : p.Number == p.Until ? p.Number.Value.ToString(CultureInfo.InvariantCulture) : FormattableString.Invariant($"{p.Number}-{p.Until}");
                if ((p?.Name ?? string.Empty) != w.Value.Name || number != System.Text.RegularExpressions.Regex.Replace(w.Value.Part, @"^0+(?=\d)", string.Empty)) { wrong++; Console.WriteLine($"{f}: read '{p?.Name}' {number}, ffprobe says '{w.Value.Name}' {w.Value.Part}"); }
            }
        }

        Console.WriteLine($"{files.Length} files, {named} with a series, {numbered} with a number, {wrong} different from ffprobe; {watch.ElapsedMilliseconds} ms");
    }
}
