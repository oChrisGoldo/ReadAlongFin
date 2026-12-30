using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace GoldTV.ReadAlong;

/// <summary>
/// An English dictionary that needs no internet: WordNet, packed by tools/build-dictionary.mjs. Words are kept in
/// compressed blocks by their first two letters, and only the block that is asked for is unpacked.
/// </summary>
public static class Dictionary
{
    private static readonly Lazy<(Dictionary<string, (int Offset, int Length)> Blocks, int Body)> _index = new(ReadIndex);
    private static readonly Lazy<Dictionary<string, string[]>> _irregular = new(() => Lines("!").ToDictionary(l => (string)l![0]!, l => l![1]!.AsArray().Select(x => (string)x!).ToArray()));

    // what WordNet's own "morphy" does: endings that may be taken off, with what goes in their place
    private static readonly (string End, string Put)[] _endings =
    [
        ("ses", "s"), ("xes", "x"), ("zes", "z"), ("ches", "ch"), ("shes", "sh"), ("men", "man"), ("ies", "y"), ("s", string.Empty),
        ("es", "e"), ("es", string.Empty), ("ed", "e"), ("ed", string.Empty), ("ing", "e"), ("ing", string.Empty),
        ("er", string.Empty), ("est", string.Empty), ("er", "e"), ("est", "e"),
    ];

    /// <summary>[{ word, senses: [{ kind, meanings: [] }] }]: the word itself, then what it is a form of. Empty when unknown.</summary>
    public static JsonArray Define(string word)
    {
        word = word.Trim().ToLowerInvariant().Replace('’', '\'').Trim('\'', '"', '.', ',', ';', ':', '!', '?', '(', ')', '“', '”', '-', '—', ' ');
        if (word.EndsWith("'s", StringComparison.Ordinal) && Find(word) is null) { word = word[..^2]; } // "it's" is a word of its own, "Tom's" is not
        if (word.Length is 0 or > 60) { return []; }

        var found = new JsonArray();
        foreach (var w in Forms(word).Distinct())
        {
            if (Find(w) is { } senses)
            {
                found.Add(new JsonObject { ["word"] = w.Replace('_', ' '), ["senses"] = senses });
                if (found.Count == 2) { break; }
            }
        }

        return found;
    }

    private static IEnumerable<string> Forms(string word)
    {
        var w = word.Replace(' ', '_');
        yield return w;
        if (w.Contains('-')) { yield return w.Replace('-', '_'); yield return w.Replace("-", string.Empty); }
        if (_irregular.Value.TryGetValue(w, out var bases)) { foreach (var b in bases) { yield return b; } }
        foreach (var (end, put) in _endings)
        {
            if (w.Length > end.Length + 1 && w.EndsWith(end, StringComparison.Ordinal)) { yield return w[..^end.Length] + put; }
        }
    }

    private static JsonArray? Find(string word)
    {
        var line = Lines(BlockOf(word)).FirstOrDefault(l => (string?)l![0] == word);
        return line is null ? null : new JsonArray([.. line[1]!.AsArray().Select(s => (JsonNode)new JsonObject { ["kind"] = (string?)s![0], ["meanings"] = s[1]!.DeepClone() })]);
    }

    /// <summary>The same rule as in tools/build-dictionary.mjs.</summary>
    private static string BlockOf(string word) => new([.. word.PadRight(2, '_').Take(2).Select(c => c is >= 'a' and <= 'z' ? c : '_')]);

    private static Stream Resource() => typeof(Dictionary).Assembly.GetManifestResourceStream("dictionary.bin") ?? throw new InvalidOperationException("the dictionary is missing");

    private static (Dictionary<string, (int Offset, int Length)> Blocks, int Body) ReadIndex()
    {
        using var s = Resource();
        var n = new byte[4];
        s.ReadExactly(n);
        var head = new byte[BinaryPrimitives.ReadInt32LittleEndian(n)];
        s.ReadExactly(head);
        return (JsonNode.Parse(head)!.AsObject().ToDictionary(p => p.Key, p => ((int)p.Value![0]!, (int)p.Value[1]!)), 4 + head.Length);
    }

    private static IEnumerable<JsonArray?> Lines(string block)
    {
        if (!_index.Value.Blocks.TryGetValue(block, out var at)) { yield break; }
        using var s = Resource();
        s.Position = _index.Value.Body + at.Offset;
        var packed = new byte[at.Length];
        s.ReadExactly(packed);
        using var text = new StreamReader(new DeflateStream(new MemoryStream(packed), CompressionMode.Decompress), Encoding.UTF8);
        while (text.ReadLine() is { } line)
        {
            if (line.Length > 0) { yield return JsonNode.Parse(line)!.AsArray(); }
        }
    }
}
