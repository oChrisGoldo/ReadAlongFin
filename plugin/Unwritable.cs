using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace ReadAlongFin;

/// <summary>
/// A full disk, or a folder that belongs to another user. Jellyfin turns some of these errors into 404, and the reader
/// takes that for a final no. With this answer it keeps the note on the device and tries again.
/// </summary>
[AttributeUsage(AttributeTargets.Class)]
public sealed class UnwritableAttribute : ExceptionFilterAttribute
{
    public override void OnException(ExceptionContext context)
    {
        if (context.Exception is not (IOException or UnauthorizedAccessException) or BadHttpRequestException)
        {
            return;
        }

        context.HttpContext.RequestServices.GetService<ILogger<UnwritableAttribute>>()?.LogError(
            "ReadAlongFin: notes and history cannot be read or written ({Error}). Does the folder belong to the user that Jellyfin runs as? {Folder}",
            context.Exception.Message,
            Plugin.Instance?.MarksFolder);
        context.Result = new StatusCodeResult(StatusCodes.Status503ServiceUnavailable);
        context.ExceptionHandled = true;
    }
}
