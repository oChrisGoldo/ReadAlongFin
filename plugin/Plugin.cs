using Jellyfin.Data.Events.Users;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Events;
using MediaBrowser.Controller.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;

namespace ReadAlongFin;

public class PluginConfiguration : BasePluginConfiguration
{
    /// <summary>Gets or sets a value indicating whether the reader is offered. Off = Jellyfin's stock reader, at once, no restart.</summary>
    public bool Enabled { get; set; } = true;

    /// <summary>
    /// Gets or sets the folders that read-along books may stream original audiobook files from.
    /// Nothing outside these folders is ever served.
    /// </summary>
#pragma warning disable CA1819
    public string[] AudioRoots { get; set; } = [];
#pragma warning restore CA1819

    /// <summary>Gets or sets a value indicating whether Jellyfin's audiobooks open in the listening screen too.</summary>
    public bool Audiobooks { get; set; } = true;

    /// <summary>Gets or sets a value indicating whether covers show what a book exists as: EPUB, audiobook, read-along.</summary>
    public bool Formats { get; set; } = true;

    /// <summary>Gets or sets a value indicating whether a book that is in a library more than once gets one card there.</summary>
    public bool OneCard { get; set; } = true;

    /// <summary>Gets or sets a value indicating whether a library of books opens with its covers. Jellyfin itself opens it with its folders.</summary>
    public bool BooksFirst { get; set; } = true;

    /// <summary>Gets or sets a value indicating whether the sort menu of a library of books offers "Author": first the authors, then their books.</summary>
    public bool ByAuthor { get; set; } = true;

    /// <summary>Gets or sets a value indicating whether "Title_ Subtitle [B0…]" becomes "Title: Subtitle" for audiobooks, in Jellyfin only. It changes what is in the library, so it has to be asked for.</summary>
    public bool TidyNames { get; set; }

    /// <summary>Gets or sets the status.json of the read-along workflow, shown on the plugin's page. Empty = not shown.</summary>
    public string WorkflowStatus { get; set; } = string.Empty;
}

public class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public Plugin(IApplicationPaths applicationPaths, IXmlSerializer xmlSerializer)
        : base(applicationPaths, xmlSerializer)
    {
        FormerName.MoveFiles(applicationPaths.PluginConfigurationsPath);
        Instance = this;
    }

    public static Plugin? Instance { get; private set; }

    /// <summary>Gets the folder with everybody's bookmarks and notes: beside the settings, where backups look.</summary>
    public string MarksFolder => Path.Combine(ApplicationPaths.PluginConfigurationsPath, "ReadAlongFin", "marks");

    /// <summary>Gets the folder with everybody's reading history and goals.</summary>
    public string HistoryFolder => Path.Combine(ApplicationPaths.PluginConfigurationsPath, "ReadAlongFin", "history");

    /// <summary>Gets the folder with what was found out about recordings. It is Jellyfin's cache: nothing in it is missed when it goes.</summary>
    public string SilencesFolder => Path.Combine(ApplicationPaths.CachePath, "ReadAlongFin", "silences");

    public override string Name => "ReadAlongFin";

    public override string Description => "Read-along books inside Jellyfin: the text and the audiobook together, with every word marked as it is spoken.";

    public override Guid Id => Guid.Parse("b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10");

    /// <summary>
    /// Leaves nothing of the plugin behind but what people made themselves: the places they reached, their bookmarks
    /// and notes, their reading history. Those are theirs, and they are found again if the plugin comes back.
    /// </summary>
    public override void OnUninstalling()
    {
        try
        {
            System.IO.File.Delete(ConfigurationFilePath);
            if (Directory.Exists(SilencesFolder)) { Directory.Delete(Path.GetDirectoryName(SilencesFolder)!, true); }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // a settings file that cannot be removed must not stop the plugin from going
        }

        base.OnUninstalling();
    }

    public IEnumerable<PluginPageInfo> GetPages() =>
    [
        new PluginPageInfo { Name = Name, EmbeddedResourcePath = "ReadAlongFin.config.html" }
    ];
}

public class ServiceRegistrator : IPluginServiceRegistrator
{
    public void RegisterServices(IServiceCollection serviceCollection, IServerApplicationHost applicationHost)
        => serviceCollection.AddHostedService<WebInjection>().AddScoped<IEventConsumer<UserDeletedEventArgs>, UserLeft>()
            .AddSingleton<Places>().AddHostedService<FormerName>()
            .AddSingleton<Shelf>().AddHostedService(s => s.GetRequiredService<Shelf>())
            .AddSingleton<Ratings>().AddHostedService(s => s.GetRequiredService<Ratings>())
            .Configure<MvcOptions>(o => o.Filters.Add<OneCard>());
}
