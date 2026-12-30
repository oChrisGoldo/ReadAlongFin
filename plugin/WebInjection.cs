using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>What File Transformation hands to a callback.</summary>
public class TransformPayload
{
    public string Contents { get; set; } = string.Empty;
}

/// <summary>
/// Adds the player to Jellyfin Web through the File Transformation plugin, in memory.
/// The keys MUST be the exact file names: File Transformation runs only one group per file
/// and an exact name beats a pattern, so "^index\.html$" would be skipped as soon as any
/// other plugin has registered "index.html".
/// </summary>
public partial class WebInjection(ILibraryManager library, ILogger<WebInjection> logger) : IHostedService
{
    private const string Marker = "readalongfin-player";
    private const string PlayerName = "ReadAlongFinPlayer";
    private static readonly Lazy<string> _head = new(BuildHead);
    private static ILibraryManager? _library; // File Transformation calls Index() without an object

    // Our own options: the shared defaults of .NET would hold on to our types after the plugin was unloaded.
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static readonly JsonSerializerOptions _asWritten = new() { WriteIndented = true };

    public static string ReadResource(string name)
    {
        using var s = typeof(WebInjection).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException($"missing resource {name}");
        using var r = new StreamReader(s);
        return r.ReadToEnd();
    }

    public static string BundleVersion { get; } = Convert.ToHexStringLower(
        SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(ReadResource("readalongfin.js"))))[..12];

    private static string BuildHead()
    {
        var stub = ReadResource("readalongfin-player.js").Trim();
        if (stub.Contains("</script", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("player stub contains </script>");
        }

        // relative to /web/, so it also works behind a Jellyfin base URL; what is "@" is filled in per page load
        var cfg = JsonSerializer.Serialize(new { bundleUrl = $"../ReadAlongFin/Client/readalongfin.js?v={BundleVersion}", server = "ReadAlongFin", audiobooks = "@", formats = "@", booksFirst = "@", byAuthor = "@" }, Json);
        return $"<script id=\"readalongfin-config\">window.ReadAlongFinConfig={cfg}</script><script id=\"{Marker}\">{stub}</script>";
    }

    /// <summary>Gets the version of File Transformation, null while it was not found.</summary>
    public static string? Found { get; private set; }

    /// <summary>Gets a value indicating whether it took the reader in.</summary>
    public static bool Registered { get; private set; }

    private static bool Enabled => Plugin.Instance?.Configuration.Enabled ?? false;

    [GeneratedRegex("<head(\\s[^>]*)?>", RegexOptions.IgnoreCase)]
    private static partial Regex HeadTag();

    /// <summary>index.html: adds the small player stub right after the head tag.</summary>
    public static string Index(TransformPayload payload)
    {
        var html = payload.Contents;
        var m = HeadTag().Match(html);
        return !Enabled || !m.Success || html.Contains($"id=\"{Marker}\"", StringComparison.Ordinal)
            ? html
            : html.Insert(m.Index + m.Length, Set(Set(Set(Set(_head.Value, "audiobooks", Plugin.Instance!.Configuration.Audiobooks), "formats", Plugin.Instance.Configuration.Formats), "booksFirst", Plugin.Instance.Configuration.BooksFirst ? BookLibraries() : false), "byAuthor", Plugin.Instance.Configuration.ByAuthor));
    }

    private static string Set(string head, string name, object value) => head.Replace($"\"{name}\":\"@\"", $"\"{name}\":{JsonSerializer.Serialize(value, Json)}", StringComparison.Ordinal);

    /// <summary>The libraries of books, for landing.js. A page never waits for them, or fails over them.</summary>
    private static string[] BookLibraries()
    {
        try { return [.. (_library?.GetVirtualFolders() ?? []).Where(v => v.CollectionType == CollectionTypeOptions.books && Guid.TryParse(v.ItemId, out _)).Select(v => Guid.Parse(v.ItemId).ToString("N"))]; }
        catch (Exception) { return []; }
    }

    /// <summary>config.json: lists the player ahead of the stock book player.</summary>
    public static string Config(TransformPayload payload)
    {
        if (!Enabled)
        {
            return payload.Contents;
        }

        try
        {
            var root = JsonNode.Parse(payload.Contents);
            if (root?["plugins"] is not JsonArray plugins || plugins.Any(p => (string?)p == PlayerName))
            {
                return payload.Contents;
            }

            var at = plugins.Select((p, i) => (Name: (string?)p, i)).Where(x => x.Name == "bookPlayer/plugin").Select(x => x.i).DefaultIfEmpty(plugins.Count).First();
            plugins.Insert(at, PlayerName);
            return root.ToJsonString(_asWritten);
        }
        catch (JsonException)
        {
            return payload.Contents; // never break the web client over this
        }
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        _library = library;
        _ = Task.Run(() => RegisterAsync(cancellationToken), cancellationToken);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    private async Task RegisterAsync(CancellationToken ct)
    {
        for (var attempt = 0; attempt < 30 && !ct.IsCancellationRequested; attempt++)
        {
            try
            {
                if (TryRegister())
                {
                    Registered = true;
                    logger.LogInformation("ReadAlongFin {Version}: player registered with File Transformation (reader {Bundle})", typeof(WebInjection).Assembly.GetName().Version, BundleVersion);
                    return;
                }
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "ReadAlongFin: registering with File Transformation failed, will retry");
            }

            await Task.Delay(TimeSpan.FromSeconds(2), ct).ConfigureAwait(false);
        }

        logger.LogError("ReadAlongFin: the File Transformation plugin was not found, so books keep opening in the stock reader");
    }

    private static bool TryRegister()
    {
        var register = AssemblyLoadContext.All.SelectMany(c => c.Assemblies)
            .FirstOrDefault(a => a.GetName().Name == "Jellyfin.Plugin.FileTransformation")
            ?.GetType("Jellyfin.Plugin.FileTransformation.PluginInterface")
            ?.GetMethod("RegisterTransformation", BindingFlags.Public | BindingFlags.Static);
        if (register is null)
        {
            return false;
        }

        Found = register.DeclaringType!.Assembly.GetName().Version?.ToString() ?? "?";

        // The JObject type must be the one File Transformation itself loaded, so take it from the method.
        var parse = register.GetParameters()[0].ParameterType.GetMethod("Parse", [typeof(string)])
            ?? throw new MissingMethodException("JObject.Parse");
        foreach (var (id, file, method) in new[]
        {
            ("6f1d1b6e-4c53-4f0c-9d8a-90a1c0de0011", "index.html", nameof(Index)),
            ("6f1d1b6e-4c53-4f0c-9d8a-90a1c0de0012", "config.json", nameof(Config)),
        })
        {
            var json = JsonSerializer.Serialize(new
            {
                id,
                fileNamePattern = file,
                callbackAssembly = typeof(WebInjection).Assembly.FullName,
                callbackClass = typeof(WebInjection).FullName,
                callbackMethod = method,
            }, Json);
            register.Invoke(null, [parse.Invoke(null, [json])]);
        }

        return true;
    }
}
