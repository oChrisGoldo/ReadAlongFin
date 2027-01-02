# Developing ReadAlongFin

Notes for whoever works on the code: how things are built, why they are the way they are, and how they are tested. Paths such as
`D:\Books` stand for your own; `local.json` (see `paths.mjs`) tells the scripts where things are.

Read-along books inside Jellyfin's web client: the narrator's voice, the sentence and the word being read highlighted, pages
that turn by themselves, tap a sentence to hear it, a place for every user on every device. Same Jellyfin, same sign-in. No
second app, no second copy of the audio. The version numbers in this text say since when something is there; everything before
0.11 was used on one server only.

Two parts:

1. **Server plugin** (`plugin/`, one DLL). Adds the reader to Jellyfin's web client in memory, through the
   [File Transformation](https://github.com/IAmParadox27/jellyfin-plugin-file-transformation) plugin; streams narration out of the original audiobook file.
   No Jellyfin file is changed.
2. **Book maker** (`pipeline/`), optional. Pairs an EPUB or a PDF with its audiobook, aligns them with Storyteller on your PC,
   checks the result, and publishes a small EPUB (text and timings, about 1 MB) into a Jellyfin book library.

## The book maker

How to set it up is in [Making read-alongs](MAKING-READ-ALONGS.md). A folder of books looks like this:

    D:\Books\Audiobooks                         the audiobooks (Author\Title or Author\Series\Title)
    D:\Books\Ebooks                             EPUBs and PDFs, or put them beside their audiobook
    D:\Books\Read-Along                         finished read-alongs: a Jellyfin library, written by the book maker

`auto` is for a scheduled task that runs every few minutes: it waits until files have stopped changing for 2 minutes, then aligns,
checks and publishes. It waits while the graphics card converts a stream or has less than 4.2 GB free.

- `pass`: 90% or more of the sentences matched and no problems. Published; Jellyfin lists it after about a minute.
- `held`: not published; the reason is in work\reports and in status.json. Not tried again until a file changes, or somebody decides.
- **Decisions** (since 0.12). status.json names for every book what can be decided (`id`, `can`). The plugin's page shows a button for each
  and leaves the answer as `work\decisions\<id>.json` (`plugin/ReadAlongController.cs`, administrators only; it writes nothing else, and only what `can`
  offers). The book maker reads and deletes them with every look, also while it makes another book. So the two never talk to each
  other directly, and may run on different machines that share the folder.
- **PDFs** (`pipeline/pdf.js`, since 0.12). pdf.js gives letters and places; lines, paragraphs, headings and chapters are worked out from sizes,
  indents and distances. Measured on one book in six layouts (paperback with drop caps and footnotes, two columns, a web page, a manuscript
  and so on): 99.98% of the words in the right order, 97 to 99% of the paragraphs exactly as in the original. The PDF read-along of *The Happy Prince* has 97.8% of
  its sentences matched. `node test\e2e\pipeline-pdf.mjs` does all of it on the graphics card, `node test\e2e\decide.mjs` presses the buttons.
- A changed EPUB or audiobook file makes the book again. Originals are only read.
- About 23 seconds of graphics-card time per hour of audio.
- **Where chapters begin** (`pipeline/starts.js`, `pipeline/hear.py`, since 0.8.3). Recordings say things that are not in the
  book ("Audible Studios presents", "Chapter Two"), and the aligner gives that time to the first or the last line. So speech
  recognition listens to every chapter start once more: the sound is cut at its pauses, every stretch is recognized alone,
  and a line gets its time only when its words were heard. What is not in the book becomes "audio-only". Takes 3 to 10
  minutes a book on the processor. `made.starts` in the book says what was found; the book as it was is in
  work\before-starts. Needs `hear` in config.json. Without it nothing else changes.
- Jellyfin does not watch a library folder that is empty. If Read-Along was ever emptied, run a library scan once.

Config keys: `audiobooks[]`, `ebooks[]`, `skip[]` (words in ebook file names to leave out), `library`, `work`,
`ffprobe`, `stalign`, `hear` (python.exe with faster-whisper), `ai` (`url` of an Ollama server, `model`, and `via`, a Docker container that can reach it), `freeCardMB`, `waitForStreams`, `settleSeconds`.

## Listening, notes, search (since 0.5.0)

- **Listening screen** (headphones in the header, or T): cover, chapter bar, large buttons. The page stays loaded behind
  it, so the text is one tap away and at the right place. The last view is remembered per device.
- **Audiobooks without a text** (`src/audiobook.js`): Jellyfin has to list them (a library of the type Books). The reader
  makes up a book from Jellyfin's chapters, in the browser only, so everything else works as usual. Jellyfin treats
  audiobooks like music: play(streamInfo), milliseconds, its own queue (`src/jellyfin.js`). Jellyfin's place leads; ours is
  used where both mean the same second, and in the first minutes, which Jellyfin does not remember. Several files are
  several books. Music is never touched. Switch: Dashboard > Plugins > ReadAlongFin. Chapter names are tidied up
  (`tidyNames`: "Orson Scott Card - Earthfall - 07 of 35" becomes "Part 7"). Chapters longer than 56 minutes are fetched in
  parts; the server moves those cuts into a pause of the narrator (`plugin/Pauses.cs`, with Jellyfin's ffmpeg, in the
  background). Measured on 77 audiobooks: 93% of the cuts fall into silence, 25% without it.
- **Bookmarks, highlights, notes** (`src/marks.js` keeps and syncs them, `src/notes.js` shows them, `plugin/MarkStore.cs`
  stores them): private to each user, one file per user and book in
  `plugins\configurations\ReadAlongFin\marks`, where Jellyfin backups look. A mark remembers its words, so it is found
  again in a new edition; it follows a book that was moved, by title and author. "Save as a text file" exports them.
- **Hold menu** (`src/holding.js`): hold a finger on a sentence, select with the mouse, or use the right button. A short tap
  still plays at once. Keys: H marks the sentence being read, B bookmark, T view, / search.
- **Search** (`src/search.js`, `src/text.js`): ignores capitals, accents and kinds of quotes; a result takes the narration along.
- **Dictionary** (`plugin/Dictionary.cs`): WordNet 3.1, inside the plugin (6 MB), no internet. `dictionary.NOTICE.txt` must
  be shipped with it. Made by `tools\build-dictionary.mjs`.
- **Chapters** come from the table of contents also where several share a file (*Pride and Prejudice*: 61 chapters in 15 files).

    node test\e2e\marks.mjs                 # the server's part: privacy, two devices, damaged files, dictionary
    node test\e2e\notes.mjs                 # hold menu, notes, search, listening screen on the dev server
    node tools\test-audiobooks.mjs setup    # once: a library of small audiobooks on the test server
    node test\e2e\audiobooks.mjs            # audiobooks in real Jellyfin Web
    node test\diagnostics\collection.mjs D:\Books\Audiobooks    # what the listening screen makes of a whole collection

Home Screen Sections (3.0.4) and small libraries: its rows "Latest ..." look for 16 titles and go back month by month, to
the year 1887 if there are fewer, once per library of that type. With 9 books that is 4 seconds of computing per visit
of the home page and per book library, and the requests go on when the browser has left. If books open slowly or not at all
after several visits to the home page, look there first. On the test server these rows are switched off.

    node test\diagnostics\open-often.mjs 30 reader2     # opens a book again and again; says what is in the way when it does not
    dotnet run --project test\cuts -- D:\Books\Audiobooks 2 quiet     # how loud it is where audiobooks are cut

## Words, pages, people (since 0.10.0)

- **Every word** (`src/words.js`, `src/spoken.js`, `pipeline/words.js`): the aligner runs a second time with `--granularity word`; what it
  heard the first time is used again. That result has a `<span>` around every word and is ten times as large, so only the times are
  taken from it: `META-INF/words/<chapter>.json` says which letters of which sentence are spoken when. The book itself stays byte
  for byte what it was, so places, bookmarks and other readers notice nothing. The mark is a CSS custom highlight: no element is
  added to the page. A sentence whose text is not the one that was measured is marked as a whole. `test/diagnostics/words-check.mjs`
  compares the times with speech recognition: after a pause, where that is exact, half of them are within 0.04 seconds.
- **When the page turns**: when the spoken word is on the next one, in the middle of a sentence too. Books without word times share the
  time of a sentence by letters (`guessWords`): good enough to turn the page, never used to mark a word.
- **A page turned by hand stays** (`state.away` in `src/reader.js`): until the voice arrives on it, or "Return to narration", play, a
  tap on a line or a chapter button. Nothing turns while a finger is on the page, or while a word is looked up.
- **People** (`src/who.js`, `pipeline/who.js`): a language model on the same PC reads the book chapter by chapter and notes who is in it;
  what it learned before is all it is told. `META-INF/who.json` in the book. A note, and another name of somebody, is shown once
  its chapter is over. Names that do not stand in the chapter are thrown away. Needs `ai` in config.json; without it there is no list.
- **Small words**: WordNet has only nouns, verbs, adjectives and adverbs. `tools/small-words.txt` has the others, written for this project.
- **Age ratings** (`plugin/Ratings.cs`): Jellyfin's own field, set for all files of a book, and locked so that a scan does not take it away.
  A read-along made later gets the rating of its book. "Not rated" in Jellyfin's filter menu is added by `OneCard`.
- **Books first** (`src/landing.js`): Jellyfin keeps the first page of a library in the browser, so it is put there, once, for whoever has
  not chosen another one.

## Between the chapters (since 0.8.3)

- The time after the last line of a chapter, a pause and often "Chapter Two", belongs to the chapter that comes (`handOver()` in
  `src/timeline.js`, `lead`): its page is there as soon as the last line is over. Before that it came after the announcement,
  about 7 seconds later in *Project Hail Mary*. The chapter buttons skip the pause (`afterPause()`).
- Lines before the first recognized one in a chapter are `unsure` and not marked. At the beginning of the book the status line
  says when the text begins.
- Chapters are read from the server one by one. The next one is fetched 1.5 seconds after a chapter begins (`fetchAhead()`), because a
  phone may have no connection when the voice gets there. If one cannot be loaded, the old page stays, the status line says
  so, and it is tried again; if the file was replaced meanwhile, it asks to open the book again.
- `test/diagnostics/chapter-turns.mjs` measures it with a real book, `chapter-starts.mjs` lists the times,
  `starts-check.mjs` compares the first words of every chapter with speech recognition, `starts-listen.mjs` shows single places.

## What a book exists as (since 0.9.0)

- **Three symbols below every cover** (`src/formats.js`): a book for the EPUB, headphones for the audiobook, a book with headphones
  for the read-along. What is missing stays faint, the read-along has the color of the theme. On the page of a book the same
  three are named and lead from one to the other. It is part of the small script in every page and asks the server
  (`ReadAlongFin/Formats`) only when a book is seen, then at most every five minutes.
- **Which files are one book** (`plugin/Titles.cs`): by the recording that a read-along names, by the folder, by the [ASIN or ISBN]
  at the end of a folder's name, or by the title together with an author. Never by a similar title alone: a wrong match would
  hide a book. Two recordings ("Booktrack Edition") stay two books.
- **By author** (`src/authors.js`, `plugin/Authors.cs`): "Author" is put into Jellyfin's own sort menu, below "Name". Whoever chooses
  it gets a page of authors in place of the covers, and the books of one with a tap: each series in its order, then what stands
  alone. Jellyfin's list stays where it is, out of sight, so any other order brings it back untouched. The server makes the lists,
  as the user who asks: names are compared without accents, dots and spaces, "Weir, Andy" is turned around, and the series comes
  from Jellyfin or from the tags of the recording. Tests: `test/e2e/authors.mjs`.
- **One card for each book** (`plugin/Shelf.cs`, `OneCard`): when a library holds a book more than once, the read-along gets the card,
  then the audiobook, then the EPUB. Nothing is changed in the library: the other ids are added to `excludeItemIds` of what a
  page asks for, so pages and numbers stay right. Only for web pages (browsers, Jellyfin's Android app); other apps have no
  symbols and see every file. Favorites, "continue" rows and single items are never hidden.
- **Names of audiobooks** (`AudiobookNames`): "Hell Divers II_ Ghosts [B01M0RXA2W]" becomes "Hell Divers II: Ghosts" in Jellyfin, with
  a sort title, because Jellyfin sorts audiobooks like songs. Files and folders keep their names.
- All of it can be switched off on the plugin's page, without a restart. Tests: `test/e2e/shelf.mjs`.
- So one library of the type Books can hold everything: the folders Read-Along, Audiobooks and Ebooks.

## The screen and the times (since 0.8.3)

- **Keep the screen on while it plays** (`src/awake.js`; a switch in the settings, on at first). While the narration plays and
  the page is seen, the device does not dim. With HTTPS that is the browser's wake lock. Jellyfin at home is mostly plain HTTP,
  where browsers offer no wake lock: there a silent, invisible picture plays as a live video, for which Chromium and Firefox
  keep the screen on. It has no sound, so it does not touch the lock screen or the media keys. The power button works as always.
  `test/diagnostics/screen-on.mjs` asks Windows itself whether the screen is held. iPhones over plain HTTP: not tested.
- **Times are real time**: at 1.25x an hour of sound is shown as 48 minutes, and a second on the counter is a second on the wall.
  That goes for the counter, the lengths in the contents, bookmarks, "Back to ..." and the lock screen (`real()` and `clock()`
  in `src/reader.js`). What is stored is the second of the recording, as before. The skip buttons go by the recording as well.

## Comfort and history (since 0.6.0)

- **Fonts** (`src/comfort.js`, `plugin/fonts`): Literata, Atkinson Hyperlegible and OpenDyslexic come with the plugin (400 KB,
  SIL Open Font License; `fonts.NOTICE.txt` must be shipped). A page of a book may load nothing from any address, so the reader
  fetches a font itself and hands it over as a blob. Code, formulas and drawings keep their letters.
- **Night theme**: by the clock (also over midnight) or with the device. A tap on a theme changes the one that is seen.
  **Brightness** is a dark layer over the reader: a web page cannot reach the lamp of the screen.
- **Spoken sentence**: five colors, as background or underline. Uncertain matches stay weaker in both.
- **Reading ruler** (`src/ruler.js`): fades everything but the current lines. It follows the voice; without one it goes where a
  finger taps, and with the arrow keys up and down, also over the end of a page.
- **Volume of this book** (`src/boost.js`): 1.5, 2 or 3 times, with a limiter, kept per book like the speed. It needs Web Audio,
  and a sound that went through that once cannot leave it again. So books that do not need it never touch it, it only takes
  over once Web Audio really runs, and if the device stops it, playing stops with a message instead of going on in silence.
  Not offered on iPhones and iPads, which stop Web Audio when the screen is locked.
- **History** (`src/history.js`, `src/historyview.js`, `plugin/HistoryStore.cs`): time per day and book, finished books, a goal
  per year; one file per user in `plugins\configurations\ReadAlongFin\history`. A device sends its own total for a day,
  never a difference, so nothing counts twice; devices add up. Reading counts while the page is on the screen and somebody
  touched it in the last three minutes. A book is finished in the last minute of its narration, or when its last page was open
  for 20 seconds; one tap takes it back, and it does not come back by itself. It can be switched off and deleted, and the
server tells the other devices so: each holds its own totals of the last days and would bring them back (since 0.8.1).

- **Shorten long pauses** (since 0.8.0; `src/silence.js`, `plugin/Silences.cs`): switched off at first. For a book where it is on, the
  server listens to the recording once with Jellyfin's ffmpeg, at low priority: 27 seconds for a book of 9 hours. What counts as
  silence depends on the loudness of the voice, so quiet recordings do not lose words. Pauses of 0.8 seconds and more shrink to
  0.4; in *Artemis* that saves 26 minutes. The list is kept in Jellyfin's cache folder and made again if it is deleted.
- **Next in the series** (since 0.7.0; `plugin/SeriesController.cs`, `plugin/SeriesTags.cs`): a card at the end of a book. The series
  comes from Jellyfin (EPUB) or, for audiobooks, from the tags of the file, which Jellyfin does not read: SERIES and SERIES-PART,
  Apple's movement, or a grouping such as "The Witcher, Book #3". The same kind of book and the same edition come first. A queue in
  Jellyfin has the right of way. `dotnet run --project test\cuts -- <folder> series` shows what a collection says.

    node test\e2e\history.mjs               # the server's part: totals, privacy, damaged files, fonts, series
    node test\e2e\comfort.mjs               # everything above in a browser, on the dev server

## Old data: rules for every change

Versions meet. A phone keeps an old page open for weeks, a book is replaced under the same file name, a run is
cut off by a power failure. Each rule below has a test that fails without it.

1. **New kind of data, new record.** The place is in Jellyfin's DisplayPreferences, which Jellyfin replaces as a whole, and
   0.4.0 sends back nothing but the place: anything stored beside it would be erased by a page that is still on 0.4.0.
   Bookmarks and notes are therefore kept by the plugin, one by one, each with the time of its last change.
2. **A field never changes its meaning.** Add fields; read what is known; ignore, and send back, the rest.
3. **Never write over what has not been seen.** Without an answer from the server the place stays on the device,
   and a newer place found later is offered, not overwritten.
4. **Only what the reader does is saved.** Opening a book is not reading it.
5. **A saved place is a hint.** Check it against the book as it is now (`src/restore.js`): second, then sentence,
   then page, then percentage. What was found in the text also sets where Play begins.
6. **Check every value that comes from storage**, one by one, against the default.
7. **Borrowed functions go back only if they are still ours**, and do nothing once the book is closed.
8. **A cache key contains everything the answer depends on**, and a failure is not cached. Parts of an audiobook
   carry the version of the file they were cut from.
9. **Files that survive a run are written beside and renamed**, and read as if they could be damaged. A lock
   needs a sign of life, not only a process number. Report and work names contain the author.
10. **Uninstalling removes our settings.** Places, bookmarks, notes and the history stay: those are theirs. When a user is removed
    from Jellyfin, theirs go too (`plugin/UserLeft.cs`, since 0.8.1).
11. **Do not remember what is still arriving.** The next chapter has a document before it has words (`textOf` in `src/text.js`).
12. **Send totals, not differences.** A message can come twice, late, or not at all (`src/history.js`).
13. **Deleted means deleted on every device.** Each device keeps a part of its own, so the server remembers who had one
    and tells them, once, to let go of it. The same goes for "switched off".
14. **Only a clear no is final.** 400, 403, 404 and 413 are answers. An expired sign-in (401) or a server that is starting
    (503) is not: what was to be sent waits.

Names that hold data and must not change without carrying the data over: the plugin's GUID, the settings file
`ReadAlongFin.xml` and the folders `ReadAlongFin\marks` and `ReadAlongFin\history` beside it, the client name `ReadAlongFin`, the ids `readalongfin-<item>`, and the browser keys
`readalongfin:*`.

    node test\e2e\leftovers.mjs             # places and settings of other versions, replaced books, lost connection
    node test\e2e\lifecycle.mjs             # dashboard restarts, update while running, uninstall (test server)
    node test\e2e\pipeline-leftovers.mjs    # what an earlier run of the workflow left behind

After Dashboard > Restart, Jellyfin keeps its former self in memory, with every plugin. An updated plugin works at
once, but its old file stays in use until Jellyfin is closed completely.

## Trying it on a server of your own

Build it, put `ReadAlongFin.dll` and `plugin/meta.json` into a folder `ReadAlongFin_<version>` in Jellyfin's plugins folder, and restart
Jellyfin. `node tools/release.mjs --try http://<address>` makes a small repository in `dist/try` instead, for any web server, and
Jellyfin installs from there as it would from GitHub.

Fastest way back, without a restart: Dashboard > Plugins > ReadAlongFin > switch the reader off.
For one browser only: `localStorage.setItem('readalongfin:disabled', '1')`.

Storyteller: only the workflow uses it, to find out when each sentence is spoken (the npm package
@storyteller-platform/align; not Storyteller's server or apps). Reading needs nothing of it: the reader plays any EPUB 3
with Media Overlays, and `standard-fixture.epub` in the tests is one without a trace of Storyteller. A read-along that is
already made keeps working if Storyteller is removed.

Phones: Jellyfin's Android app only lets sound start from a tap a few seconds old at most, so the reader asks during
the tap and starts when the audio is there (since 0.3.2).

Parts (since 0.4.0): a browser reads the whole index of an audio file before it makes a sound, 5 to 20 MB for a long
audiobook. For .m4b and .m4a files the server therefore cuts out one chapter at a time, with an index of its own of a few
hundred KB; the sound is the original bytes and nothing is written to disk (plugin/Mp4Audio.cs, src/parts.js). Files with an
unusual index, and mp3, are served whole as before. `test/cuts` checks this against a whole library, reading only:

    dotnet run --project test\cuts -- D:\Books\Audiobooks 2

Lock screen and headphones (since 0.4.0): src/nowplaying.js.

If a book opens as plain text, without narration controls, in one browser only: that browser is using Jellyfin's
standard reader. Ctrl + F5 on a Jellyfin page loads everything fresh. Up to 0.3.0 this happened in every browser that
had used the server before the plugin was installed: it kept its old copy of config.json, which lists the players, and
did not ask for a new one. Since 0.3.1 the reader's stub in index.html asks past that copy.

Jellyfin versions: the plugin is built with the packages of 12.0.0 and runs on 12.0 to 12.4 as it is. For a new Jellyfin, run `test/systems` first.

The notices that have to be shipped with the plugin are `plugin\*.NOTICE.txt`.

## Layout

    src/                 reader: timeline, narration engine, sanitizer, loader, store, UI, Jellyfin player
    plugin/              C# plugin: WebInjection (File Transformation), EpubAudio (streaming), controller, settings page
    pipeline/            readalong.mjs (scan, make, starts, words, who, verify, accept), match.js, starts.js, words.js, who.js, hear.py
    vendor/foliate-js/   foliate-js @ 78914aef (MIT); patches listed in PATCHES.md
    dist/                build output
    dev/                 mock server and harness page for the browser suites
    test/unit            node --test
    test/cuts            cuts real audiobooks and compares the sound with the original (.NET, needs ffmpeg)
    test/e2e             run.mjs (reader), soak.mjs, plugin.mjs (HTTP and security), jellyfin.mjs (real Jellyfin Web),
                         neighbours.mjs (films keep working)
    test/fixtures        generators for the synthetic books
    test/diagnostics     small probes: at-time.mjs, sentences.mjs, ...
    test/systems         the systems Jellyfin runs on, in Docker, and the devices people read on
    tools/               build-plugin.ps1, release.mjs, jellyfin-test*.{ps1,mjs}, test-all.ps1
    paths.mjs            where things are on this PC, with tools/local.ps1; local.json overrides both and is not published

## Build and test (PowerShell; use npm.cmd)

    npm.cmd ci
    powershell -ExecutionPolicy Bypass -File tools\build-plugin.ps1     # reader + plugin -> dist\plugin
    powershell -ExecutionPolicy Bypass -File tools\test-all.ps1         # build, test server, every suite: about 20 minutes
    npm.cmd test
    node test\e2e\run.mjs                                               # synthetic books
    node test\e2e\run.mjs --books ..\work\realbooks
    node test\e2e\soak.mjs --books ..\work\realbooks --rounds 40

Isolated Jellyfin (127.0.0.1:18096, own data folder; never touches an installed Jellyfin):

    powershell -ExecutionPolicy Bypass -File tools\jellyfin-test.ps1 setup | update | plugins | start | restart | stop
    node tools\jellyfin-test-init.mjs      # first time: 2 test users, book library
    node tools\jellyfin-test-slim.mjs      # audiobook folder and the watched library
    node test\e2e\plugin.mjs
    node test\e2e\jellyfin.mjs
    node test\e2e\neighbours.mjs
    node test\e2e\phone.mjs               # Android's rule for sound, real taps, slow lines
    node test\e2e\ways-in.mjs              # every button that starts a book, as administrator and as a normal user
    node test\e2e\returning-browser.mjs    # a browser that knew Jellyfin before the plugin was installed

The systems people run Jellyfin on, each in a container of its own. The plugin is installed from the catalog there, as it will be by
others: official images 12.0 to 12.4, LinuxServer.io, the Debian and Ubuntu packages, ARM 64 (emulated), a container without root
that can write nothing but its settings, one core with 1 GB, and a server behind nginx with HTTPS and a path of its own:

    node test\systems\systems.mjs [--only docker-12.4,arm] [--keep]     # --clean removes what is left
    node test\systems\clients.mjs                                     # 18 browsers and screens, on a server that was kept

What happens when nobody reads the instructions, and rough treatment. Both use the same address for the catalog as the tests above,
so run one after the other:

    node test\systems\careless.mjs [--only old,steps,books]            # steps left out or in the wrong order, nonsense in the settings, 40 broken or odd books
    node test\systems\stress.mjs [--only monkey,faults,garbage,load,big] [--minutes 2] [--seed 1]     # everything pressed at random, a server that goes away, 3,000 broken requests, 40 people, 4,000 books

The workflow itself, on one short book in its own folder (about 1 minute):

    powershell -ExecutionPolicy Bypass -File test\e2e\pipeline-hold.ps1
    powershell -ExecutionPolicy Bypass -File test\e2e\pipeline-auto.ps1

Listen to random sentences with speech-to-text, independent of Storyteller:

    ..\tools\asr\Scripts\python.exe test\diagnostics\spotcheck.py <read-along.epub> D:\Books\Audiobooks 30
