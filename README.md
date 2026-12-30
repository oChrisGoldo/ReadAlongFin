# ReadAlongFin

A Jellyfin plugin for people who read and listen. It opens books in Jellyfin's web client and Android app with the
narrator's voice, marks every word as it is spoken, and turns the pages by itself. Audiobooks without a text get a
listening screen of their own.

No second server, no second sign-in, no second copy of your audio.

> Not released yet. In the code the plugin still goes by its first name, *Gold Read-Along* (`GoldReadAlong`,
> `GoldTV.ReadAlong`). Those names hold people's places and notes, so they change only together with a step that carries
> the data over.

## What you get

**Reading along**
- The sentence is highlighted, and in it the word that is being spoken. The page turns when the voice reaches the next one.
- Tap a sentence to hear it. Turn a page yourself and it stays there; one tap brings you back to the voice.
- Your place is kept per user on the server, to the second, on every device.
- Four themes, a night theme by the clock, brightness, text size and spacing, three extra fonts (one made for dyslexia), a reading ruler.

**Listening**
- Large buttons, chapters, a sleep timer that can wait for the end of the chapter, speed and volume per book, lock-screen controls.
- After a pause it goes back a little. Long pauses can be shortened, and a slip of the finger can be undone.
- A long audiobook starts within seconds on a slow line: the server sends one chapter at a time.
- When a book ends, the next one of its series is offered.

**Looking things up**
- Hold a finger on a word: a dictionary that works without the internet.
- Hold it on a name: who that is, as far as you have read. The list of people is made at home by a language model of your own (optional).
- Bookmarks, highlights in four colors and notes, for each user alone, with a text file to take along. Search in the whole book.
- A reading history with hours per week, finished books and a goal for the year. It can be switched off and deleted.

**In the library**
- Three symbols below every cover: is there an EPUB, an audiobook, a read-along? One card for each book.
- Age ratings for books. Films bring theirs along, books have none, so a child's account sees them all. Here they can be
  given, one by one or for a whole writer, and Jellyfin's own limits and filters then apply.

## What it needs

- Jellyfin **12.4**. The plugin is built against that version; others are not tested.
- The [File Transformation](https://github.com/IAmParadox27/jellyfin-plugin-file-transformation) plugin, 3.0.3 or later. It adds
  the player to the web client in memory; no file of Jellyfin is changed.
- Books as EPUB in a library of the type *Books*. For the voice: EPUB 3 with Media Overlays, the open standard for
  synchronized books. Ordinary EPUBs work too, without a voice.
- Audiobooks as .m4b, .m4a or .mp3, also in a library of the type *Books*.

It runs on Windows and in the official Docker image on Linux. TV apps do not use Jellyfin's web client, so they do not show it.

## Settings

Dashboard > Plugins > ReadAlongFin. Every part can be switched off by itself, and without a restart: the reader, the listening
screen, the symbols, one card for each book, opening a library with its covers, tidy names for audiobooks. The same page lists
the books without an age rating.

*Audiobook folders* is only for read-alongs whose sound is an audiobook file of its own. Nothing outside these folders is ever sent.

## Making read-alongs

You need the EPUB and the audiobook of the same book, and a tool that finds out when each word is spoken.
[Making read-alongs](docs/MAKING-READ-ALONGS.md) describes one way. Any EPUB 3 with Media Overlays works, wherever it comes from.

## What it stores, and where

| What | Where |
| --- | --- |
| Places in books | Jellyfin's own display preferences, per user |
| Bookmarks, highlights, notes | `plugins/configurations/GoldTV.ReadAlong/marks`, one file per user and book |
| Reading history and goals | `plugins/configurations/GoldTV.ReadAlong/history`, one file per user |
| Age ratings | Jellyfin's own field for them |
| Pauses found in recordings | Jellyfin's cache folder; safe to delete |

Nothing leaves your server. Through the plugin nobody can read another user's notes or history, administrators included.
Whoever can open the files on the server can. Uninstalling removes the settings and keeps what people wrote. When a user is
removed from Jellyfin, their notes and history are deleted.

## Known limits

- Books with DRM cannot be opened.
- The volume boost is not offered on iPhones and iPads, because they silence it when the screen is locked. Nobody has tried an iPhone yet.
- Browsers from before 2023 mark the sentence, but not the word in it.
- Each new Jellyfin version needs a new build of the plugin.

## Building

See [Developing](docs/DEVELOPING.md).

## License and thanks

[GPL-3.0](LICENSE), like Jellyfin's own plugins.

With parts of [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT) and [zip.js](https://github.com/gildas-lormeau/zip.js) (BSD),
the WordNet dictionary, and the fonts Literata, Atkinson Hyperlegible and OpenDyslexic (SIL Open Font License). Their notices are in
`plugin/*.NOTICE.txt` and come with every build. The timings come from the alignment tool of the
[Storyteller](https://storyteller-platform.gitlab.io/storyteller/) project (MIT), which is not part of this repository.
