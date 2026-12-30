using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>One narration file a read-along book refers to, and where its bytes really are.</summary>
public sealed record AudioSource(string FilePath, long Offset, long Length, string ContentType, string Kind);

/// <summary>
/// Finds the audio behind a read-along EPUB:
///  - "epub":    an uncompressed entry inside the EPUB (what Storyteller writes), streamed in place;
///  - "library": the original audiobook file, named by META-INF/readalongfin.json in a slim EPUB.
/// </summary>
public static class EpubAudio
{
    public const string MapEntry = "META-INF/readalongfin.json";
    private const string MapWas = "META-INF/gold-readalong.json"; // in books made before 0.11

    private static readonly Dictionary<string, string> _types = new(StringComparer.OrdinalIgnoreCase)
    {
        [".mp3"] = "audio/mpeg", [".m4a"] = "audio/mp4", [".m4b"] = "audio/mp4", [".mp4"] = "audio/mp4",
        [".aac"] = "audio/aac", [".ogg"] = "audio/ogg", [".oga"] = "audio/ogg", [".opus"] = "audio/ogg",
        [".flac"] = "audio/flac", [".wav"] = "audio/wav", [".webm"] = "audio/webm",
    };

    private static readonly ConcurrentDictionary<string, CacheEntry> _cache = new(StringComparer.Ordinal);

    public static string? TypeOf(string path) => _types.GetValueOrDefault(Path.GetExtension(path));

    /// <summary>All narration files of a book. A null value means it is referenced but cannot be served.</summary>
    public static IReadOnlyDictionary<string, AudioSource?> List(string epubPath, IReadOnlyList<string> audioRoots) => Resolve(Look(epubPath), epubPath, audioRoots);

    /// <summary>Text and voice belong together: an EPUB 3 with media overlays.</summary>
    public static bool IsReadAlong(string epubPath) => Look(epubPath) is { Overlays: true } e && (e.Embedded.Count > 0 || e.External.Count > 0);

    private static CacheEntry Look(string epubPath)
    {
        var info = new FileInfo(epubPath);
        if (_cache.TryGetValue(epubPath, out var hit) && hit.Length == info.Length && hit.Modified == info.LastWriteTimeUtc)
        {
            return hit;
        }

        var embedded = new Dictionary<string, AudioSource?>(StringComparer.Ordinal);
        var overlays = false;
        using (var fs = Open(epubPath))
        {
            foreach (var e in ReadCentralDirectory(fs))
            {
                overlays |= e.Name.EndsWith(".smil", StringComparison.OrdinalIgnoreCase);
                if (TypeOf(e.Name) is { } type)
                {
                    // Only stored entries can be streamed by range; a compressed one is left to the browser
                    embedded[e.Name] = e.Method == 0 && !e.Encrypted
                        ? new AudioSource(epubPath, DataOffset(fs, e.LocalOffset), e.Size, type, "epub")
                        : null;
                }
            }
        }

        if (_cache.Count > 200_000) // more than any library: with less, a large one would be read again and again
        {
            _cache.Clear();
        }

        return _cache[epubPath] = new CacheEntry(info.Length, info.LastWriteTimeUtc, embedded, ReadMap(epubPath), overlays);
    }

    private static Dictionary<string, AudioSource?> Resolve(CacheEntry entry, string epubPath, IReadOnlyList<string> audioRoots)
    {
        var all = new Dictionary<string, AudioSource?>(entry.Embedded, StringComparer.Ordinal);
        foreach (var (name, file) in entry.External)
        {
            all.TryAdd(name, ResolveExternal(file, epubPath, audioRoots));
        }

        return all;
    }

    /// <summary>
    /// An EPUB is untrusted input, so the file it names is only accepted when it is an audio file that lies
    /// beside the EPUB or under a folder the administrator listed, and has exactly the recorded size.
    /// </summary>
    internal static AudioSource? ResolveExternal(ExternalFile file, string epubPath, IReadOnlyList<string> audioRoots)
    {
        if (string.IsNullOrWhiteSpace(file.File) || TypeOf(file.File) is not { } type)
        {
            return null;
        }

        var beside = Path.GetDirectoryName(epubPath)!;
        var named = file.File.Replace('\\', '/'); // written on Windows, read anywhere
        foreach (var (root, relative) in audioRoots.Where(r => !string.IsNullOrWhiteSpace(r)).Select(r => (r, named)).Prepend((beside, Path.GetFileName(named))))
        {
            string full;
            try
            {
                var fullRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
                if (!Path.IsPathFullyQualified(root) || Path.IsPathRooted(relative))
                {
                    continue;
                }

                full = Path.GetFullPath(Path.Combine(fullRoot, relative));
                if (!full.StartsWith(fullRoot + Path.DirectorySeparatorChar, StringComparison.Ordinal))
                {
                    continue;
                }
            }
            catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException)
            {
                continue;
            }

            var info = new FileInfo(full);
            if (info.Exists && info.Length == file.Bytes)
            {
                return new AudioSource(full, 0, info.Length, type, "library");
            }
        }

        return null;
    }

    public static FileStream Open(string path) => new(path, new FileStreamOptions
    {
        Mode = FileMode.Open, Access = FileAccess.Read, Share = FileShare.ReadWrite | FileShare.Delete,
        Options = FileOptions.Asynchronous | FileOptions.RandomAccess, BufferSize = 1 << 16,
    });

    private static Dictionary<string, ExternalFile> ReadMap(string epubPath)
    {
        try
        {
            using var fs = Open(epubPath);
            using var zip = new ZipArchive(fs, ZipArchiveMode.Read);
            var e = zip.GetEntry(MapEntry) ?? zip.GetEntry(MapWas);
            if (e is null || e.Length > 1 << 20)
            {
                return [];
            }

            using var s = e.Open();
            return JsonSerializer.Deserialize<AudioMap>(s, WebInjection.Json)?.Audio ?? [];
        }
        catch (Exception ex) when (ex is JsonException or InvalidDataException)
        {
            return [];
        }
    }

    private static IEnumerable<ZipEntry> ReadCentralDirectory(FileStream fs)
    {
        var tail = new byte[(int)Math.Min(fs.Length, 65557 + 20)];
        ReadAt(fs, fs.Length - tail.Length, tail);
        var eocd = -1;
        for (var i = tail.Length - 22; i >= 0 && eocd < 0; i--)
        {
            eocd = U32(tail, i) == 0x06054b50 ? i : -1;
        }

        if (eocd < 0)
        {
            throw new InvalidDataException("not a zip file");
        }

        long count = U16(tail, eocd + 10), size = U32(tail, eocd + 12), offset = U32(tail, eocd + 16);
        if ((count == 0xFFFF || size == 0xFFFFFFFF || offset == 0xFFFFFFFF) && eocd >= 20 && U32(tail, eocd - 20) == 0x07064b50)
        {
            var z = new byte[56];
            ReadAt(fs, I64(tail, eocd - 20 + 8), z);
            if (U32(z, 0) != 0x06064b50)
            {
                throw new InvalidDataException("bad zip64 record");
            }

            (count, size, offset) = (I64(z, 32), I64(z, 40), I64(z, 48));
        }

        if (size is < 0 or > 64 << 20 || offset < 0 || offset + size > fs.Length)
        {
            throw new InvalidDataException("bad zip directory");
        }

        var cd = new byte[size];
        ReadAt(fs, offset, cd);
        var p = 0;
        for (long n = 0; n < count && p + 46 <= cd.Length && U32(cd, p) == 0x02014b50; n++)
        {
            int flags = U16(cd, p + 8), method = U16(cd, p + 10), nameLen = U16(cd, p + 28), extraLen = U16(cd, p + 30), commentLen = U16(cd, p + 32);
            long packed = U32(cd, p + 20), plain = U32(cd, p + 24), local = U32(cd, p + 42);
            var name = Encoding.UTF8.GetString(cd, p + 46, nameLen);
            for (int x = p + 46 + nameLen, end = x + extraLen; x + 4 <= end; x += 4 + U16(cd, x + 2))
            {
                if (U16(cd, x) == 1)
                {
                    var q = x + 4;
                    if (plain == 0xFFFFFFFF) { plain = I64(cd, q); q += 8; }
                    if (packed == 0xFFFFFFFF) { q += 8; }
                    if (local == 0xFFFFFFFF) { local = I64(cd, q); }
                }
            }

            yield return new ZipEntry(name, method, (flags & 1) != 0, plain, local);
            p += 46 + nameLen + extraLen + commentLen;
        }
    }

    private static long DataOffset(FileStream fs, long local)
    {
        var h = new byte[30];
        ReadAt(fs, local, h);
        return U32(h, 0) == 0x04034b50 ? local + 30 + U16(h, 26) + U16(h, 28) : throw new InvalidDataException("bad local header");
    }

    private static void ReadAt(FileStream fs, long offset, byte[] buffer)
    {
        fs.Position = offset;
        fs.ReadExactly(buffer);
    }

    private static ushort U16(byte[] b, int i) => BinaryPrimitives.ReadUInt16LittleEndian(b.AsSpan(i));

    private static uint U32(byte[] b, int i) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(i));

    private static long I64(byte[] b, int i) => BinaryPrimitives.ReadInt64LittleEndian(b.AsSpan(i));

    private sealed record ZipEntry(string Name, int Method, bool Encrypted, long Size, long LocalOffset);

    private sealed record CacheEntry(long Length, DateTime Modified, Dictionary<string, AudioSource?> Embedded, Dictionary<string, ExternalFile> External, bool Overlays);

    internal sealed record AudioMap(int V, Dictionary<string, ExternalFile>? Audio);

    public sealed record ExternalFile(string File, long Bytes);
}

/// <summary>The indexes of the audiobooks in use. Reading one takes a moment and up to 20 MB, so a few are kept.</summary>
public static class AudioIndexes
{
    private const int Keep = 3;
    private static readonly Lock _lock = new();
    private static readonly List<(string Key, Lazy<Mp4Audio?> Index)> _recent = [];

    /// <summary>Null when this file is not one that can be cut.</summary>
    public static Mp4Audio? Of(AudioSource source, Microsoft.Extensions.Logging.ILogger logger)
    {
        if (source.ContentType != "audio/mp4")
        {
            return null;
        }

        var key = $"{source.FilePath}|{source.Offset}|{source.Length}|{File.GetLastWriteTimeUtc(source.FilePath).Ticks}";
        Lazy<Mp4Audio?> index;
        lock (_lock)
        {
            var i = _recent.FindIndex(r => r.Key == key);
            index = i >= 0 ? _recent[i].Index : new Lazy<Mp4Audio?>(() => Load(source, logger));
            if (i >= 0) { _recent.RemoveAt(i); }
            _recent.Add((key, index));
            if (_recent.Count > Keep) { _recent.RemoveAt(0); }
        }

        try
        {
            return index.Value;
        }
        catch (Exception ex)
        {
            // the disk was busy, or the index is damaged: whole file now, but do not remember the failure
            logger.LogWarning(ex, "ReadAlongFin: cannot read the index of {File}", source.FilePath);
            lock (_lock) { _recent.RemoveAll(r => ReferenceEquals(r.Index, index)); }
            return null;
        }
    }

    private static Mp4Audio? Load(AudioSource source, Microsoft.Extensions.Logging.ILogger logger)
    {
        using var s = new WindowStream(EpubAudio.Open(source.FilePath), source.Offset, source.Length);
        var index = Mp4Audio.Read(s);
        if (index is null) { logger.LogInformation("ReadAlongFin: {File} is served whole, its index cannot be cut", source.FilePath); }
        return index;
    }

    /// <summary>Changes with the file: parts cut from another version of it are refused, and browsers fetch anew.</summary>
    public static string TagOf(AudioSource s) => $"{File.GetLastWriteTimeUtc(s.FilePath).Ticks:x}-{s.Offset:x}-{s.Length:x}";
}

/// <summary>A read-only, seekable window onto part of a file, with some bytes of our own in front if wanted.</summary>
public sealed class WindowStream(FileStream inner, long start, long window, byte[]? front = null) : Stream
{
    private readonly byte[] _front = front ?? [];
    private readonly long length = window + (front?.Length ?? 0);
    private long _pos;

    public override bool CanRead => true;

    public override bool CanSeek => true;

    public override bool CanWrite => false;

    public override long Length => length;

    public override long Position { get => _pos; set => Seek(value, SeekOrigin.Begin); }

    public override long Seek(long offset, SeekOrigin origin)
    {
        var target = origin switch { SeekOrigin.Begin => offset, SeekOrigin.Current => _pos + offset, _ => length + offset };
        return _pos = target is >= 0 ? target : throw new IOException("seek before start");
    }

    public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

    public override int Read(Span<byte> buffer)
    {
        var n = (int)Math.Clamp(length - _pos, 0, buffer.Length);
        if (n == 0) { return 0; }
        if (_pos < _front.Length) { return FromFront(buffer); }
        inner.Position = start + _pos - _front.Length;
        n = inner.Read(buffer[..n]);
        _pos += n;
        return n;
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        var n = (int)Math.Clamp(length - _pos, 0, buffer.Length);
        if (n == 0) { return 0; }
        if (_pos < _front.Length) { return FromFront(buffer.Span); }
        inner.Position = start + _pos - _front.Length;
        n = await inner.ReadAsync(buffer[..n], cancellationToken).ConfigureAwait(false);
        _pos += n;
        return n;
    }

    private int FromFront(Span<byte> buffer)
    {
        var part = _front.AsSpan((int)_pos);
        part = part[..Math.Min(part.Length, buffer.Length)];
        part.CopyTo(buffer);
        _pos += part.Length;
        return part.Length;
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
        => ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override void Flush() { }

    public override void SetLength(long value) => throw new NotSupportedException();

    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    protected override void Dispose(bool disposing)
    {
        if (disposing) { inner.Dispose(); }
        base.Dispose(disposing);
    }
}
