# Changes

## 0.12.0

- You can use a PDF instead of an EPUB. My book maker pulls the text out of it, throws away page numbers and running titles, puts cut words
  and paragraphs back together, finds the chapters, and makes a read-along from it. Scanned pages without text don't work, and it says so.
- No book maker? `node pipeline/readalong.mjs pdf "book.pdf"` turns a PDF into an EPUB that you can give to Storyteller.
- Approve, Reject and Reprocess. When a book is held back because something didn't match, you decide on the plugin's page, with the
  reason right there. You can undo it. Before this you had to type a command on the PC.
- Under the covers a PDF counts as the text of a book when it has the same name and author. Other PDFs are left alone.

## 0.11.0

The first version for everybody. Before this it only ran on my own server.

- Installs from Jellyfin's plugin catalog, on 12.0 to 12.4.
- New name inside and out. If you are me: places, notes, history and settings moved over by themselves.
- The plugin's page says what is wrong when the reader does not show up.
- "Author" in the sort menu of a book library: first the authors, then their books, series by series.
- Administrators can see how much people saved and delete all of it, without reading any of it.
- Accounts without "Allow media playback" can read a read-along but not listen to it, like everywhere else in Jellyfin.
- Tidying the names of audiobooks is off until you switch it on, because it changes your library.
- A file that is damaged, or is not a book at all, says so instead of opening an empty page.
- When the server can't save a note (full disk, wrong owner of the folder), your device keeps it and tries again.
- Thousands of books are fine: nobody waits while the plugin looks through them for the first time.
- Fields in the settings can be read in Safari with a dark theme.
- The settings fit on very small phones.
- The spoken sentence can be seen in Windows high contrast mode.

What it could do before that is in the [README](README.md).
