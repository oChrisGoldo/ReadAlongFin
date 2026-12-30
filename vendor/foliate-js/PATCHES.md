# Local changes to foliate-js

Vendored from https://github.com/johnfactotum/foliate-js at the commit in `COMMIT`.
Files are unmodified except:

1. `paginator.js`, `View.destroy()`: guard `this.document?.body`. Leaving a section
   while its iframe document is still loading (e.g. tapping a TOC entry right after a
   cover page opens) threw `ResizeObserver.unobserve: parameter 1 is not of type
   'Element'` and aborted the navigation. Found by test/e2e on real Storyteller output.
   Suitable for upstreaming.

2. `paginator.js`, `View.load()` / `View.destroy()` / `#display()`: a section that is still
   loading when another navigation replaces it has its iframe removed, so its 'load' event
   never fires and the promise returned by `goTo()` never settled. It now settles, and the
   replaced navigation stops there. Found by a test run that hung.
   Suitable for upstreaming.

3. `paginator.js`, `View.render()`: return while the section's document has no body yet. A window
   that changed its size in that moment threw `Cannot destructure property 'style' of null`; the
   section is rendered by `load()` anyway. Found by test/e2e/notes.mjs.
   Suitable for upstreaming.

4. `paginator.js`, `#turnPage()`: the lock that keeps a second page turn out is opened in `finally`, and nothing is
   loaded where there is no section. With continuous scrolling, "previous" at the top of the first section and "next" at
   the end of the last one threw `Cannot read properties of undefined (reading 'load')`; the lock stayed shut, and no
   page could be turned until the book was opened again. Found by test/e2e/notes.mjs.
   Suitable for upstreaming.

5. `paginator.js`, `#afterScroll()`, `setStyles()`, the listener for the device's color scheme: do nothing while the
   section has no body yet (`getComputedStyle` and `createTreeWalker`: parameter 1 is not of type 'Element' / 'Node').
   Suitable for upstreaming.

6. `paginator.js`, `#display()`: of several navigations at once, the newest one counts, whichever section arrives first;
   a second place in a section that is still loading waits for it. Found by test/e2e/notes.mjs.
   Suitable for upstreaming.

7. `paginator.js`, `#goTo()` / `#display()`: a section that cannot be loaded (no connection) leaves the page as it is and
   sends `load-failed`. Before, the paginator lost its place (`#index` was undefined) and no page could be turned.
   Suitable for upstreaming.

8. `paginator.js`, `snap()`: a finger that lets go on the first or the last page of the book, just after the screen was
   turned, scrolled to the empty page beyond it and threw `Cannot read properties of undefined (reading 'load')`. The page
   stays now. Found by test/systems/stress.mjs.
   Suitable for upstreaming.

9. `paginator.js`, `#display()`: a section whose iframe has gone by the time it could be shown (the book was closed) is left
   alone; `anchor()` was called without a document. Found by test/systems/stress.mjs.
   Suitable for upstreaming.

10. `view.js`, `goToFraction()`: does nothing once the view is closed, as `goTo()` does. It threw when somebody tapped a
   mark and closed the book at once. Found by test/systems/stress.mjs.
   Suitable for upstreaming.

11. `paginator.js`, `Paginator.destroy()`: works without a page. Where the connection was lost before the first one came, it
   threw `Cannot read properties of undefined (reading 'destroy')`, and the reader could not be closed. Found by
   test/systems/stress.mjs.
   Suitable for upstreaming.
