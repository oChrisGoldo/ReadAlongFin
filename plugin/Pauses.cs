using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;

namespace GoldTV.ReadAlong;

/// <summary>
/// Where the narrator pauses. A chapter can last for hours, and the reader fetches it in parts: where one ends and the
/// next begins, nobody should be speaking. Jellyfin's ffmpeg listens to the seconds before each cut, once per file and in
/// the background; until it has answered, the cut stays where it was asked for.
/// </summary>
public static partial class Pauses
{
    private const double Window = 8; // seconds; people pause for breath more often than that
    private static readonly ConcurrentDictionary<string, int> _found = new();
    private static readonly ConcurrentDictionary<string, bool> _searching = new();

    [GeneratedRegex(@"silence_end: ([\d.]+) \| silence_duration: ([\d.]+)")]
    private static partial Regex Silence();

    /// <summary>For each of these frames the pause before it, as far as it is known by now.</summary>
    /// <param name="version">changes when the file does</param>
    /// <param name="ffmpeg">as Jellyfin names it: a path, or just "ffmpeg"</param>
    public static Dictionary<int, int> Before(string file, string version, Mp4Audio index, IReadOnlyCollection<int> frames, string? ffmpeg)
    {
        string Key(int frame) => $"{version}|{frame}";
        var missing = frames.Where(f => !_found.ContainsKey(Key(f))).ToList();
        if (missing.Count > 0 && !string.IsNullOrEmpty(ffmpeg) && _searching.TryAdd(version, true))
        {
            _ = Task.Run(async () =>
            {
                try
                {
                    if (_found.Count > 20000) { _found.Clear(); }
                    foreach (var f in missing) { _found[Key(f)] = await Find(file, index, f, ffmpeg).ConfigureAwait(false); }
                }
                finally { _searching.TryRemove(version, out var _); }
            });
        }

        return frames.ToDictionary(f => f, f => _found.GetValueOrDefault(Key(f), f));
    }

    /// <summary>The middle of the longest pause in the seconds before a frame, or the frame itself when there is none.</summary>
    public static async Task<int> Find(string file, Mp4Audio index, int frame, string ffmpeg)
    {
        var start = Math.Max(0, index.TimeOf(frame) - Window);
        static string N(double s) => s.ToString("F3", CultureInfo.InvariantCulture);
        using var p = new Process
        {
            StartInfo = new ProcessStartInfo(ffmpeg, ["-hide_banner", "-nostats", "-ss", N(start), "-t", N(Window), "-i", file, "-map", "0:a:0", "-af", "silencedetect=noise=-35dB:d=0.12", "-f", "null", "-"])
            {
                RedirectStandardError = true, CreateNoWindow = true, UseShellExecute = false,
            },
        };
        try
        {
            p.Start();
            try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
            var text = await p.StandardError.ReadToEndAsync().WaitAsync(TimeSpan.FromSeconds(20)).ConfigureAwait(false);
            var best = Silence().Matches(text)
                .Select(m => (End: double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture), Long: double.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture)))
                .Where(s => s.End <= Window + 0.1).OrderByDescending(s => s.Long).FirstOrDefault();
            return best.Long > 0 ? Math.Min(frame, index.FrameAt(start + best.End - (best.Long / 2))) : frame;
        }
        catch (Exception ex) when (ex is TimeoutException or IOException or InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            try { p.Kill(); } catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
            return frame;
        }
    }
}
