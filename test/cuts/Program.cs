// Checks Mp4Audio against real audiobooks, which are only read: cuts stretches out of every file,
// decodes them with ffmpeg and compares the sound with the original at the same second.
//
//   dotnet run --project test/cuts -- <folder or file> [cuts per file] [ffmpeg.exe]
using System.Diagnostics;
using System.Globalization;
using GoldTV.ReadAlong;

// With "quiet" at the end it measures instead how loud the places are at which audiobooks are cut (Pauses.cs).
var root = args[0];
var quiet = args[^1] == "quiet";
var per = args.Length > 1 && int.TryParse(args[1], CultureInfo.InvariantCulture, out var asked) ? asked : 2;
var ffmpeg = args.Length > 2 && !quiet ? args[2] : @"C:\Program Files\Jellyfin\Server\ffmpeg.exe";
string[] files = File.Exists(root) ? [root] : [.. Directory.GetFiles(root, "*", SearchOption.AllDirectories).Where(f => f.EndsWith(".m4b", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".m4a", StringComparison.OrdinalIgnoreCase)).Order()];
if (args.Length > 1 && args[1] == "series") { SeriesReport.Run(files, args.ElementAtOrDefault(2)); return 0; }
var rnd = new Random(4);
var temp = Path.Combine(Path.GetTempPath(), $"gra-cut-{Environment.ProcessId}.m4a");
int whole = 0, good = 0, silent = 0, bad = 0;
double worst = 0, indexMs = 0;
long largestHead = 0;
var refused = new List<string>();
if (quiet)
{
    List<double> before = [], after = [];
    var search = new Stopwatch();
    foreach (var file in files.Where((_, i) => i % 5 == 0))
    {
        using var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (Mp4Audio.Read(fs) is not { } a) { continue; }
        for (var i = 0; i < per; i++)
        {
            var frame = a.FrameAt(60 + (rnd.NextDouble() * Math.Max(1, a.Seconds - 120)));
            var speech = Loud(Decode(file, a.TimeOf(frame) - 6).Sound);
            if (speech < 50) { continue; } // music or silence for a long time
            search.Start();
            var pause = await Pauses.Find(file, a, frame, ffmpeg);
            search.Stop();
            foreach (var (f, list) in new[] { (frame, before), (pause, after) }) { list.Add(Loud(Decode(file, a.TimeOf(f) - 0.05).Sound.Take(800).ToArray()) / speech); }
        }
    }

    foreach (var (name, l) in new[] { ("at the round number", before), ("in the pause before it", after) })
    {
        l.Sort();
        Console.WriteLine($"{name}: {l.Count} places; loudness compared with the voice: median {l[l.Count / 2]:P0}, 9 of 10 below {l[l.Count * 9 / 10]:P0}; quiet (below 10%): {l.Count(v => v < 0.1) / (double)l.Count:P0}, in the middle of a sound (above 50%): {l.Count(v => v > 0.5) / (double)l.Count:P0}");
    }

    Console.WriteLine($"{search.ElapsedMilliseconds / Math.Max(1, after.Count)} ms per search");
    return 0;
}

double Loud(short[] s) => Math.Sqrt(s.Select(v => (double)v * v).DefaultIfEmpty().Average());
foreach (var file in files)
{
    using var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
    var clock = Stopwatch.StartNew();
    var a = Mp4Audio.Read(fs);
    indexMs = Math.Max(indexMs, clock.ElapsedMilliseconds);
    if (a is null) { whole++; refused.Add(Path.GetFileName(file)); continue; }
    for (var i = 0; i < per; i++)
    {
        // the ending first, then random stretches of ten minutes
        const double Length = 600;
        var at = i == 0 ? Math.Max(0, a.Seconds - 60) : rnd.NextDouble() * Math.Max(1, a.Seconds - 700);
        int from = a.FrameAt(at), to = at + Length >= a.Seconds ? a.Frames : a.FrameAt(at + Length);
        var start = a.TimeOf(from);
        var cut = a.Cut(from, to);
        if (cut is null || start > at + 0.001 || start < at - 0.2) { bad++; Console.WriteLine($"NO CUT  {Path.GetFileName(file)} at {at:F0} (got {start:F3})"); continue; }
        largestHead = Math.Max(largestHead, cut.Head.Length);
        using (var o = File.Create(temp))
        {
            o.Write(cut.Head);
            fs.Position = cut.Start;
            var buffer = new byte[1 << 20];
            for (var left = cut.Length; left > 0;) { var n = fs.Read(buffer, 0, (int)Math.Min(left, buffer.Length)); if (n == 0) { break; } o.Write(buffer, 0, n); left -= n; }
        }

        var inside = i == 0 ? 5.0 : 30.0;
        var (x, ex) = Decode(temp, inside);
        var (y, ey) = Decode(file, start + inside);
        var loud = Math.Sqrt(y.Select(v => (double)v * v).DefaultIfEmpty().Average());
        if (ex.Length > 0 && ey.Length == 0) { bad++; Console.WriteLine($"ERROR   {Path.GetFileName(file)} at {at:F0}: {ex.Trim().Split('\n')[0]}"); continue; }
        if (loud < 20) { silent++; continue; }
        var (lag, match) = Compare(x, y);
        // at 8 kHz a shift of less than one sample already looks like a difference, so settle it at the
        // file's own rate, where the same sound is the same sound
        if (Math.Abs(lag) <= 0.05)
        {
            var (fine, _) = Decode(temp, inside, a.Rate);
            var (truth, _) = Decode(file, start + inside, a.Rate);
            (lag, match) = Compare(fine, truth, a.Rate, 40);
        }

        if (match > 0.995 && Math.Abs(lag) <= 0.001) { good++; worst = Math.Max(worst, Math.Abs(lag)); }
        else { bad++; Console.WriteLine($"DIFFERS {Path.GetFileName(file)} at {at:F0}: off by {lag * 1000:F2} ms, match {match:F4}"); }
    }
}

File.Delete(temp);
Console.WriteLine($"{files.Length} files: {good} cuts sound the same, {silent} fell in silence, {bad} bad; worst shift {worst * 1000:F2} ms; slowest index {indexMs:F0} ms; largest new index {largestHead / 1024} KB for 10 minutes");
Console.WriteLine($"served whole instead: {whole} {string.Join(" | ", refused.Take(12))}");
return bad == 0 ? 0 : 1;

(short[] Sound, string Error) Decode(string file, double at, int rate = 8000)
{
    var p = Process.Start(new ProcessStartInfo(ffmpeg, ["-v", "error", "-ss", at.ToString("F4", CultureInfo.InvariantCulture), "-i", file, "-map", "0:a:0", "-t", "6", "-ac", "1", "-ar", rate.ToString(CultureInfo.InvariantCulture), "-f", "s16le", "-"]) { RedirectStandardOutput = true, RedirectStandardError = true })!;
    var error = p.StandardError.ReadToEndAsync();
    var m = new MemoryStream();
    p.StandardOutput.BaseStream.CopyTo(m);
    p.WaitForExit();
    var b = m.ToArray();
    var s = new short[b.Length / 2];
    Buffer.BlockCopy(b, 0, s, 0, s.Length * 2);
    return (s, error.Result);
}

// how far x has to move (in seconds) to lie on y, and how well it then fits (1 = the same)
static (double Lag, double Match) Compare(short[] x, short[] y, int rate = 8000, int Reach = 1200)
{
    double best = -1;
    int at = 0, n = Math.Min(x.Length, y.Length) - Reach;
    if (n < Reach + 4000) { return (9, 0); }
    for (var lag = -Reach; lag <= Reach; lag++)
    {
        double xy = 0, xx = 0, yy = 0;
        for (var i = Reach; i < n; i += 2) { double p = x[i + lag], q = y[i]; xy += p * q; xx += p * p; yy += q * q; }
        var c = xy / Math.Sqrt((xx * yy) + 1);
        if (c > best) { best = c; at = lag; }
    }

    return (at / (double)rate, best);
}
