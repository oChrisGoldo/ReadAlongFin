using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace GoldTV.ReadAlong;

/// <summary>
/// Where nothing is said in a recording, for "skip silence". Jellyfin's ffmpeg listens to the whole file once, at low
/// priority, and only for a book whose listener has switched this on. The result is kept in Jellyfin's cache folder: it can
/// be deleted at any time and is made again when it is needed.
/// How quiet is silent depends on the recording: a whisper in a quiet one must not be taken for a pause.
/// </summary>
public static partial class Silences
{
    public const double Shortest = 0.6; // seconds
    private const int Method = 1; // raise it when Find() finds other pauses than before: what is kept from then on has another name
    private static readonly SemaphoreSlim _one = new(1); // one book at a time
    private static readonly ConcurrentDictionary<string, Work> _works = new();

    [GeneratedRegex(@"silence_(start|end): (-?[\d.]+)")]
    private static partial Regex Edge();

    [GeneratedRegex(@"mean_volume: (-?[\d.]+) dB")]
    private static partial Regex Mean();

    [GeneratedRegex(@"\btime=(\d+):(\d\d):(\d\d)")]
    private static partial Regex Position();

    /// <summary>What is known by now. Null: something went wrong, and asking again within the hour does not help.</summary>
    public static (bool Ready, double Progress, double[][] Found)? Of(string file, string version, double seconds, string folder, string? ffmpeg)
    {
        var kept = Path.Combine(folder, $"{version}-{Method}.json");
        if (_works.TryGetValue(version, out var w))
        {
            if (w.Found is not null) { return (true, 1, w.Found); }
            if (!w.Failed) { return (false, w.Progress, []); }
            if (w.Began > DateTime.UtcNow.AddHours(-1)) { return null; }
            _works.TryRemove(version, out _);
        }

        if (Load(kept) is { } found)
        {
            _works[version] = new Work { Found = found };
            return (true, 1, found);
        }

        if (string.IsNullOrEmpty(ffmpeg)) { return null; }
        var work = new Work();
        if (_works.TryAdd(version, work)) { _ = Task.Run(() => Search(file, seconds, kept, ffmpeg, work)); }
        return (false, 0, []);
    }

    private static double[][]? Load(string path)
    {
        try
        {
            return File.Exists(path) ? JsonSerializer.Deserialize<double[][]>(File.ReadAllBytes(path))?.Where(s => s is { Length: 2 }).ToArray() : null;
        }
        catch (Exception ex) when (ex is JsonException or IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static async Task Search(string file, double seconds, string kept, string ffmpeg, Work work)
    {
        await _one.WaitAsync().ConfigureAwait(false);
        try
        {
            work.Began = DateTime.UtcNow;
            var found = await Find(file, seconds, ffmpeg, p => work.Progress = p).ConfigureAwait(false);
            work.Found = found;
            Directory.CreateDirectory(Path.GetDirectoryName(kept)!);
            await File.WriteAllBytesAsync($"{kept}.partial", JsonSerializer.SerializeToUtf8Bytes(found)).ConfigureAwait(false);
            File.Move($"{kept}.partial", kept, true);
        }
        catch (Exception ex) when (ex is IOException or InvalidOperationException or InvalidDataException or UnauthorizedAccessException or System.ComponentModel.Win32Exception or TimeoutException)
        {
            work.Failed = work.Found is null; // found, but not kept, is good enough until the next start
        }
        finally
        {
            if (_works.Count > 200) { foreach (var old in _works.Where(x => x.Value.Found is not null && x.Value != work).Take(100).ToList()) { _works.TryRemove(old.Key, out _); } }
            _one.Release();
        }
    }

    /// <summary>All pauses of at least <see cref="Shortest"/> seconds: [begin, end].</summary>
    public static async Task<double[][]> Find(string file, double seconds, string ffmpeg, Action<double>? progress = null)
    {
        // the voice's own loudness, from five minutes out of the middle
        double? mean = null;
        await Run(ffmpeg, ["-ss", N(Math.Max(0, (seconds / 2) - 150)), "-t", "300", "-i", file, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"], line =>
        {
            if (Mean().Match(line) is { Success: true } m) { mean = Num(m.Groups[1].Value); }
        }).ConfigureAwait(false);
        if (mean is not { } loud) { throw new InvalidDataException("no sound"); }
        var floor = Math.Clamp(loud - 24, -65, -36);

        var found = new List<double[]>();
        double? from = null;
        await Run(ffmpeg, ["-i", file, "-map", "0:a:0", "-af", $"silencedetect=noise={N(floor)}dB:d={N(Shortest)}", "-f", "null", "-"], line =>
        {
            foreach (Match m in Edge().Matches(line))
            {
                if (m.Groups[1].Value == "start") { from = Math.Max(0, Num(m.Groups[2].Value)); }
                else if (from is { } a) { found.Add([Math.Round(a, 2), Math.Round(Num(m.Groups[2].Value), 2)]); from = null; }
            }

            if (progress is not null && seconds > 0 && Position().Match(line) is { Success: true } t) { progress(Math.Min(0.99, ((Num(t.Groups[1].Value) * 3600) + (Num(t.Groups[2].Value) * 60) + Num(t.Groups[3].Value)) / seconds)); }
        }).ConfigureAwait(false);
        return [.. found];
    }

    private static string N(double v) => v.ToString("0.###", CultureInfo.InvariantCulture);

    private static double Num(string s) => double.Parse(s, CultureInfo.InvariantCulture);

    private static async Task Run(string ffmpeg, string[] arguments, Action<string> line)
    {
        using var p = new Process { StartInfo = new ProcessStartInfo(ffmpeg, ["-hide_banner", "-nostdin", "-threads", "1", .. arguments]) { RedirectStandardError = true, CreateNoWindow = true, UseShellExecute = false } };
        p.Start();
        try
        {
            try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }

            // lines end with \r while ffmpeg reports how far it is; ReadLine takes those too. Nothing for a minute: it hangs.
            while (await p.StandardError.ReadLineAsync().WaitAsync(TimeSpan.FromMinutes(1)).ConfigureAwait(false) is { } l) { line(l); }
            await p.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10)).ConfigureAwait(false);
            if (p.ExitCode != 0) { throw new InvalidDataException($"ffmpeg ended with {p.ExitCode}"); }
        }
        finally
        {
            try { if (!p.HasExited) { p.Kill(); } } catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
        }
    }

    private sealed class Work
    {
        public DateTime Began { get; set; } = DateTime.UtcNow;

        public double Progress { get; set; }

        public bool Failed { get; set; }

        public double[][]? Found { get; set; }
    }
}
