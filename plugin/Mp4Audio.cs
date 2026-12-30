using System.Buffers.Binary;
using System.Text;

namespace GoldTV.ReadAlong;

/// <summary>
/// Reads the index of an audiobook file (.m4b, .m4a) and cuts out a stretch of it as a small, complete
/// audio file: a new index for just that stretch, followed by the untouched audio bytes of the original.
///
/// Why: a browser has to read the whole index before it can make a sound, and the index of a 16 hour
/// book is 11 MB. The index of one chapter is a few hundred KB. Nothing is converted and nothing is
/// written to disk.
/// </summary>
public sealed class Mp4Audio
{
    private const int MaxIndex = 96 << 20;

    private readonly int _rate;          // ticks per second of the audio track
    private readonly long _shift;        // ticks of the track that are not presented at the start (edit list)
    private readonly byte[] _stsd;       // the codec description, copied as it is
    private readonly int[] _sizes;       // bytes per frame
    private readonly long[] _chunkAt;    // where each chunk starts in the file
    private readonly int[] _chunkFirst;  // first frame of each chunk, plus one closing entry
    private readonly (long Frame, long Time, uint Delta)[] _times;
    private readonly long _duration;

    private Mp4Audio(int rate, long shift, byte[] stsd, int[] sizes, long[] chunkAt, int[] chunkFirst, (long, long, uint)[] times, long duration)
        => (_rate, _shift, _stsd, _sizes, _chunkAt, _chunkFirst, _times, _duration) = (rate, shift, stsd, sizes, chunkAt, chunkFirst, times, duration);

    /// <summary>Gets the number of audio frames in the file.</summary>
    public int Frames => _sizes.Length;

    /// <summary>Gets the ticks per second of the audio track, which is its sample rate.</summary>
    public int Rate => _rate;

    /// <summary>Gets the length in seconds.</summary>
    public double Seconds => (_duration - _shift) / (double)_rate;

    /// <summary>Null when this is not a file that can be cut safely; the caller then serves it whole.</summary>
    public static Mp4Audio? Read(Stream file)
    {
        try
        {
            var moov = FindMoov(file);
            return moov is null ? null : Parse(moov);
        }
        catch (Exception ex) when (ex is InvalidDataException or EndOfStreamException or ArgumentException or IndexOutOfRangeException or OverflowException)
        {
            return null; // damaged or unusual: never guess
        }
    }

    /// <summary>When a frame starts, in seconds as a player shows them.</summary>
    public double TimeOf(int frame) => (TicksOf(frame) - _shift) / (double)_rate;

    /// <summary>The last frame that starts at or before this second.</summary>
    public int FrameAt(double seconds)
    {
        var t = (long)Math.Floor((seconds * _rate) + 0.5) + _shift;
        int lo = 0, hi = _times.Length - 1;
        while (lo < hi)
        {
            var mid = (lo + hi + 1) / 2;
            if (_times[mid].Time <= t) { lo = mid; } else { hi = mid - 1; }
        }

        var (first, time, delta) = _times[lo];
        var end = lo + 1 < _times.Length ? _times[lo + 1].Frame : Frames;
        var frame = delta == 0 ? first : first + Math.Max(0, (t - time) / delta);
        return (int)Math.Clamp(Math.Min(frame, end - 1), 0, Frames - 1);
    }

    /// <summary>Frames [from, to) as a file of their own. Null when their bytes lie scattered through the original.</summary>
    public Mp4Cut? Cut(int from, int to)
    {
        if (from < 0 || to > Frames || from >= to)
        {
            return null;
        }

        // which bytes of the original, chunk by chunk; neighbours are joined
        var runs = new List<(long At, long Bytes, int Count)>();
        var c = Array.BinarySearch(_chunkFirst, 0, _chunkAt.Length, from);
        c = c < 0 ? ~c - 1 : c;
        while (c + 1 < _chunkAt.Length && _chunkFirst[c + 1] <= from) { c++; } // chunks without frames
        long useful = 0;
        for (; c < _chunkAt.Length && _chunkFirst[c] < to; c++)
        {
            var at = _chunkAt[c];
            var f = _chunkFirst[c];
            for (; f < from; f++) { at += _sizes[f]; }
            int count = 0;
            long bytes = 0;
            for (; f < Math.Min(to, _chunkFirst[c + 1]); f++, count++) { bytes += _sizes[f]; }
            if (count == 0) { continue; }
            useful += bytes;
            if (runs.Count > 0 && runs[^1].At + runs[^1].Bytes == at) { runs[^1] = (runs[^1].At, runs[^1].Bytes + bytes, runs[^1].Count + count); }
            else { runs.Add((at, bytes, count)); }
        }

        long start = runs.Min(r => r.At), end = runs.Max(r => r.At + r.Bytes), window = end - start;
        if (window > (useful * 3 / 2) + (1 << 20) || window > uint.MaxValue - (64 << 20) || TicksOf(to) - TicksOf(from) > uint.MaxValue)
        {
            return null;
        }

        // the index is written twice: its size does not depend on the offsets in it
        var head = Head(from, to, runs, start, 0, window);
        head = Head(from, to, runs, start, head.Length, window);
        return new Mp4Cut(head, start, window);
    }

    private byte[] Head(int from, int to, List<(long At, long Bytes, int Count)> runs, long start, int headLength, long window)
    {
        var w = new BoxWriter();
        long t0 = TicksOf(from), ticks = TicksOf(to) - t0;
        w.Box("ftyp", () => { w.Text("M4A "); w.U32(0x200); w.Text("M4A "); w.Text("isom"); w.Text("mp42"); });
        w.Box("moov", () =>
        {
            w.Full("mvhd", 0, () => { w.U32(0); w.U32(0); w.U32((uint)_rate); w.U32((uint)ticks); w.U32(0x00010000); w.U16(0x0100); w.Zero(10); w.Matrix(); w.Zero(24); w.U32(2); });
            w.Box("trak", () =>
            {
                w.Full("tkhd", 7, () => { w.U32(0); w.U32(0); w.U32(1); w.U32(0); w.U32((uint)ticks); w.Zero(8); w.U16(0); w.U16(0); w.U16(0x0100); w.U16(0); w.Matrix(); w.U32(0); w.U32(0); });
                w.Box("mdia", () =>
                {
                    w.Full("mdhd", 0, () => { w.U32(0); w.U32(0); w.U32((uint)_rate); w.U32((uint)ticks); w.U16(0x55C4); w.U16(0); });
                    w.Full("hdlr", 0, () => { w.U32(0); w.Text("soun"); w.Zero(12); w.Text("Sound\0"); });
                    w.Box("minf", () =>
                    {
                        w.Full("smhd", 0, () => w.U32(0));
                        w.Box("dinf", () => w.Full("dref", 0, () => { w.U32(1); w.Full("url ", 1, () => { }); }));
                        w.Box("stbl", () =>
                        {
                            w.Raw(_stsd);
                            w.Full("stts", 0, () => Times(w, from, to));
                            w.Full("stsc", 0, () =>
                            {
                                var rows = new List<(int Chunk, int Count)>();
                                for (var i = 0; i < runs.Count; i++) { if (rows.Count == 0 || rows[^1].Count != runs[i].Count) { rows.Add((i + 1, runs[i].Count)); } }
                                w.U32((uint)rows.Count);
                                foreach (var (chunk, count) in rows) { w.U32((uint)chunk); w.U32((uint)count); w.U32(1); }
                            });
                            w.Full("stsz", 0, () => { w.U32(0); w.U32((uint)(to - from)); for (var i = from; i < to; i++) { w.U32((uint)_sizes[i]); } });
                            w.Full("stco", 0, () => { w.U32((uint)runs.Count); foreach (var r in runs) { w.U32((uint)(headLength + r.At - start)); } });
                        });
                    });
                });
            });
        });
        w.U32((uint)(window + 8)); // the audio itself follows, straight from the original file
        w.Text("mdat");
        return w.ToArray();
    }

    private void Times(BoxWriter w, int from, int to)
    {
        var rows = new List<(long Count, uint Delta)>();
        for (var i = 0; i < _times.Length; i++)
        {
            long a = Math.Max(from, _times[i].Frame), b = Math.Min(to, i + 1 < _times.Length ? _times[i + 1].Frame : Frames);
            if (b > a) { rows.Add((b - a, _times[i].Delta)); }
        }

        w.U32((uint)rows.Count);
        foreach (var (count, delta) in rows) { w.U32((uint)count); w.U32(delta); }
    }

    private long TicksOf(int frame)
    {
        if (frame >= Frames) { return _duration; }
        int lo = 0, hi = _times.Length - 1;
        while (lo < hi)
        {
            var mid = (lo + hi + 1) / 2;
            if (_times[mid].Frame <= frame) { lo = mid; } else { hi = mid - 1; }
        }

        return _times[lo].Time + ((frame - _times[lo].Frame) * _times[lo].Delta);
    }

    // ---------------------------------------------------------------- reading
    private static byte[]? FindMoov(Stream file)
    {
        var h = new byte[16];
        for (long at = 0; at + 8 <= file.Length;)
        {
            file.Position = at;
            file.ReadExactly(h, 0, (int)Math.Min(16, file.Length - at));
            long size = BinaryPrimitives.ReadUInt32BigEndian(h);
            var head = 8;
            if (size == 1) { size = BinaryPrimitives.ReadInt64BigEndian(h.AsSpan(8)); head = 16; }
            else if (size == 0) { size = file.Length - at; }
            if (size < head || at + size > file.Length) { return null; }
            if (Encoding.ASCII.GetString(h, 4, 4) == "moov")
            {
                if (size - head > MaxIndex) { return null; }
                var moov = new byte[size - head];
                file.Position = at + head;
                file.ReadExactly(moov);
                return moov;
            }

            at += size;
        }

        return null;
    }

    private static Mp4Audio? Parse(byte[] moov)
    {
        var whole = new Box(string.Empty, 0, moov.Length);
        Box? track = null, media = null;
        foreach (var trak in Children(moov, whole).Where(b => b.Name == "trak"))
        {
            var mdia = Child(moov, trak, "mdia");
            if (mdia is null || Child(moov, mdia, "hdlr") is not { } hdlr || Encoding.ASCII.GetString(moov, hdlr.At + 8, 4) != "soun") { continue; }
            if (track is not null) { return null; } // two sound tracks: which one the player takes is its own choice
            (track, media) = (trak, mdia);
        }

        if (track is null || media is null) { return null; }
        var mdhd = Child(moov, media, "mdhd") ?? throw new InvalidDataException();
        var rate = checked((int)U32(moov, mdhd.At + (moov[mdhd.At] == 0 ? 12 : 20)));
        var stbl = Child(moov, Child(moov, media, "minf") ?? throw new InvalidDataException(), "stbl") ?? throw new InvalidDataException();
        var stsd = Child(moov, stbl, "stsd") ?? throw new InvalidDataException();
        if (rate <= 0 || U32(moov, stsd.At + 4) != 1 || Encoding.ASCII.GetString(moov, stsd.At + 12, 4) != "mp4a" || Child(moov, stbl, "ctts") is not null) { return null; }

        // at most one plain edit, "start this far into the track", and before it a moment of nothing
        long shift = 0;
        if (Child(moov, track, "edts") is { } edts && Child(moov, edts, "elst") is { } elst)
        {
            var wide = moov[elst.At] == 1;
            var n = U32(moov, elst.At + 4);
            (long Length, long Start) Edit(int i) => wide
                ? (BinaryPrimitives.ReadInt64BigEndian(moov.AsSpan(elst.At + 8 + (i * 20))), BinaryPrimitives.ReadInt64BigEndian(moov.AsSpan(elst.At + 16 + (i * 20))))
                : (U32(moov, elst.At + 8 + (i * 12)), BinaryPrimitives.ReadInt32BigEndian(moov.AsSpan(elst.At + 12 + (i * 12))));
            var wait = 0L;
            if (n == 2 && Edit(0) is { Start: -1 } nothing && Child(moov, whole, "mvhd") is { } mvhd)
            {
                wait = nothing.Length * rate / Math.Max(1, U32(moov, mvhd.At + (moov[mvhd.At] == 0 ? 12 : 20)));
            }
            else if (n > 1)
            {
                return null;
            }

            if (n > 0)
            {
                var start = Edit((int)n - 1).Start;
                if (start < 0 || start > rate || wait > rate) { return null; }
                shift = start - wait;
            }
        }

        var stsz = Child(moov, stbl, "stsz") ?? throw new InvalidDataException();
        var same = checked((int)U32(moov, stsz.At + 4));
        var sizes = new int[checked((int)U32(moov, stsz.At + 8))];
        if (sizes.Length == 0) { return null; }
        for (var i = 0; i < sizes.Length; i++) { sizes[i] = same != 0 ? same : checked((int)U32(moov, stsz.At + 12 + (i * 4))); }

        var stts = Child(moov, stbl, "stts") ?? throw new InvalidDataException();
        var times = new List<(long, long, uint)>();
        long frame = 0, time = 0;
        for (var i = 0; i < U32(moov, stts.At + 4); i++)
        {
            uint count = U32(moov, stts.At + 8 + (i * 8)), delta = U32(moov, stts.At + 12 + (i * 8));
            if (count == 0) { continue; }
            times.Add((frame, time, delta));
            frame += count;
            time += (long)count * delta;
        }

        if (frame != sizes.Length) { return null; }

        var narrow = Child(moov, stbl, "stco");
        var offsets = narrow ?? Child(moov, stbl, "co64") ?? throw new InvalidDataException();
        var chunkAt = new long[checked((int)U32(moov, offsets.At + 4))];
        for (var i = 0; i < chunkAt.Length; i++)
        {
            chunkAt[i] = narrow is not null ? U32(moov, offsets.At + 8 + (i * 4)) : BinaryPrimitives.ReadInt64BigEndian(moov.AsSpan(offsets.At + 8 + (i * 8)));
        }

        var stsc = Child(moov, stbl, "stsc") ?? throw new InvalidDataException();
        var chunkFirst = new int[chunkAt.Length + 1];
        var rows = U32(moov, stsc.At + 4);
        for (long r = 0, f = 0; r < rows; r++)
        {
            var p = stsc.At + 8 + ((int)r * 12);
            long from = U32(moov, p) - 1L, to = r + 1 < rows ? U32(moov, p + 12) - 1L : chunkAt.Length;
            var per = U32(moov, p + 4);
            for (var c = from; c < to; c++) { chunkFirst[c] = checked((int)f); f += per; chunkFirst[c + 1] = checked((int)f); }
        }

        return chunkFirst[^1] != sizes.Length ? null
            : new Mp4Audio(rate, shift, moov[(stsd.At - 8)..stsd.End], sizes, chunkAt, chunkFirst, [.. times], time);
    }

    private static uint U32(byte[] b, int at) => BinaryPrimitives.ReadUInt32BigEndian(b.AsSpan(at));

    private static Box? Child(byte[] b, Box parent, string name) => Children(b, parent).FirstOrDefault(x => x.Name == name);

    private static IEnumerable<Box> Children(byte[] b, Box parent)
    {
        for (var at = parent.At; at + 8 <= parent.End;)
        {
            long size = U32(b, at);
            if (size == 0) { size = parent.End - at; }
            if (size < 8 || at + size > parent.End) { throw new InvalidDataException("bad box"); } // 64-bit sizes do not occur inside an index
            yield return new Box(Encoding.ASCII.GetString(b, at + 4, 4), at + 8, (int)(at + size));
            at += (int)size;
        }
    }

    private sealed record Box(string Name, int At, int End);

    private sealed class BoxWriter
    {
        private readonly MemoryStream _s = new();

        public void Box(string name, Action body)
        {
            var at = _s.Position;
            U32(0);
            Text(name);
            body();
            var end = _s.Position;
            _s.Position = at;
            U32((uint)(end - at));
            _s.Position = end;
        }

        public void Full(string name, uint flags, Action body) => Box(name, () => { U32(flags); body(); });

        public void U16(ushort v) { Span<byte> b = stackalloc byte[2]; BinaryPrimitives.WriteUInt16BigEndian(b, v); _s.Write(b); }

        public void U32(uint v) { Span<byte> b = stackalloc byte[4]; BinaryPrimitives.WriteUInt32BigEndian(b, v); _s.Write(b); }

        public void Text(string s) => _s.Write(Encoding.ASCII.GetBytes(s));

        public void Raw(byte[] b) => _s.Write(b);

        public void Zero(int n) => _s.Write(new byte[n]);

        public void Matrix() { foreach (var v in (uint[])[0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]) { U32(v); } }

        public byte[] ToArray() => _s.ToArray();
    }
}

/// <summary>A stretch of an audiobook: a fresh index, then this many bytes of the original from this place on.</summary>
public sealed record Mp4Cut(byte[] Head, long Start, long Length);
