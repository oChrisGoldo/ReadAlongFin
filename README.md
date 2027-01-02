# ReadAlongFin

![ReadAlongFin](docs/images/logo.png)

Read and listen to your books at the same time, right inside Jellyfin.

The narrator plays, the words light up as they are spoken, and the pages turn on their own. No second server, no second
login, no second copy of your audiobooks. Just Jellyfin.

No EPUB for a book? The audiobook still gets a proper listening screen with big buttons.

![A page of The Velveteen Rabbit, with the spoken sentence and the spoken word marked](docs/images/reading.png)

> This is an early version. It runs on my own server every day, but nobody besides me has used it yet. If something breaks on
> yours, [tell me](https://github.com/oChrisGoldo/ReadAlongFin/issues).

## Install

You need Jellyfin 12.0 or later. In Jellyfin, go to **Dashboard > Plugins > Repositories** and add these two:

| Name | Address |
| --- | --- |
| File Transformation | `https://www.iamparadox.dev/jellyfin/plugins/manifest.json` |
| ReadAlongFin | `https://raw.githubusercontent.com/oChrisGoldo/ReadAlongFin/main/manifest.json` |

Then install **File Transformation** and **ReadAlongFin** from the catalog and restart Jellyfin. That's it. Updates show up in the
same place.

Now open a book. If it still opens in the old reader, press Ctrl + F5 once, or close and reopen the app. The plugin's own page
tells you if something is missing.

## What it does

![The listening screen on a phone, and the library with its symbols](docs/images/phone.png)

**Reading along**
- Lights up the sentence, and the exact word being spoken inside it.
- Turns the page when the voice gets there, not before.
- Turn the page yourself and it stays put. One tap takes you back to the voice.
- Tap any sentence to hear it.
- Remembers your spot to the second, for each user, on every device.
- Themes, night mode, fonts (one made for dyslexia), text size, a reading ruler.

**Listening**
- Big buttons, chapters, sleep timer, speed and volume per book, lock-screen controls.
- Keeps the screen on while it plays.
- Shows real time. At 1.5x, an hour left means 40 minutes left.
- Can shorten long pauses, and offers the next book in the series when you finish one.

**Looking things up**
- Hold a word for the dictionary. It works offline.
- Hold a name to see who that is, only up to where you are, so no spoilers. Your own AI at home makes that list. It's optional.
- Bookmarks, highlights, notes and search. Notes are private to each user.
- Reading history and a yearly goal, if you want one.

**In your library**
- Three symbols under every cover: EPUB (or PDF), audiobook, read-along. You can see at a glance what you still need.
- One card per book instead of three.
- Sort by author: you see only the authors, tap one, and get their books series by series. It's in the sort menu.
- Age ratings for books. Books don't come with one, so a kid's account sees everything. Now you can set them, one at a time or a
  whole author at once.

## Pair it with Storyteller

This only exists because of [Storyteller](https://storyteller.sh/). It takes your ebook and your
audiobook and works out exactly when everything is spoken. ReadAlongFin plays the result inside Jellyfin.

So get both. Make your read-along books with Storyteller, drop them in your Jellyfin library, and read along. If you like what
this does, go [support them](https://opencollective.com/storyteller) too.

Already have EPUB 3 books with Media Overlays from somewhere else? Those work as well.

**Only have a PDF?** That works too. [Turn it into an EPUB first](docs/MAKING-READ-ALONGS.md#from-a-pdf), it's one command. Then
make the read-along from that.

## What you need

- Jellyfin **12.0 to 12.4**. Not 10.x, sorry: that one is built on something older.
- The [File Transformation](https://github.com/IAmParadox27/jellyfin-plugin-file-transformation) plugin, 3.0.3 or later.
- A library of the type *Books* with your EPUBs and audiobooks (.m4b, .m4a or .mp3). Keep them in separate folders, for example
  `Audiobooks`, `Ebooks` and `Read-Along`, all in one library. If an EPUB lies in the same folder as an audiobook, Jellyfin only
  shows the audiobook.
- For the voice and text together: read-along books made with Storyteller. [Here is how I make mine](docs/MAKING-READ-ALONGS.md).

Works in the browser and in the Jellyfin Android app. TV apps can't show it, because they don't use Jellyfin's web pages.

### If something doesn't work

| What you see | What to do |
| --- | --- |
| ReadAlongFin is not in the catalog | Your Jellyfin is older than 12.0, or there is a typo in the address. |
| Books still open in the old reader | File Transformation is missing, or Jellyfin wasn't restarted after you installed both. The plugin's page tells you which one it is. Then press Ctrl + F5. |
| Your books don't show up in Jellyfin at all | The library has to be of the type *Books*. *Mixed*, *Music* and *Movies* don't list them. |
| "The file is damaged, or it is not an EPUB" | The copy broke off, or it's a different kind of file with `.epub` at the end. Copy or download it again. |
| "The narration audio for this book was not found" | The audiobook was moved. Put its new folder into *Audiobook folders* on the plugin's page. |

Don't worry about breaking Jellyfin. The tests leave out steps, do them in the wrong order, fill in nonsense and open broken books, and
at worst you are back in the standard reader.

### What I tested

The plugin was installed from its catalog on a fresh Jellyfin on each of these, and then used:

| System | Result |
| --- | --- |
| Official Docker image, Jellyfin 12.0, 12.1, 12.2, 12.3 and 12.4 | works |
| LinuxServer.io image (Unraid and many NAS) | works |
| Debian 13 and Ubuntu 24.04 packages | works |
| ARM 64, like a Raspberry Pi (emulated, so slow, but it all worked) | works |
| Docker without root and with a read-only system | works |
| One processor core and 1 GB of memory | works |
| Behind nginx with HTTPS and a base URL | works |
| Windows | works, that's what I run |
| macOS server | not tested, I don't have one |

Then I was mean to it: 40 people at once, a library of 4,000 books, more than 40 broken or odd files, a server that goes away in the
middle of a sentence, and a robot that presses everything at random for minutes. That found a few bugs, and they are fixed.

For reading: Edge and Chrome, Firefox, the engine of Safari, and screen sizes from a 320-pixel phone to a 4K monitor. The iPhone and
iPad results come from a simulator. If you have a real one, I'd love to hear how it goes.

## Settings

Dashboard > Plugins > ReadAlongFin. You can switch off every part on its own, no restart needed. The list of books without an
age rating is on the same page.

## Your data

Nothing leaves your server.

| What | Where it is |
| --- | --- |
| Your place in a book | Jellyfin's own preferences, per user |
| Bookmarks, highlights, notes | `plugins/configurations/ReadAlongFin/marks` |
| Reading history and goals | `plugins/configurations/ReadAlongFin/history` |
| Age ratings | Jellyfin's own field |

Other users can't read your notes through the plugin, not even admins. Anyone who can open the files on the server can.
Uninstall it and the settings go, but what people wrote stays, so it is all there if you come back. If you want everything gone, press
"Delete them all" on the plugin's page first. Delete a user and their notes and history go too.

## What it can't do

- Open books with DRM.
- Make a read-along from a scanned PDF. Those are just pictures of pages, there is no text in them to light up.
- Boost the volume on iPhones and iPads.
- Light up single words when the book only has timing for whole sentences. My [book maker](docs/MAKING-READ-ALONGS.md) adds the words.
- Light up single words in browsers from before 2023. You still get the sentence.
- Run on a new Jellyfin version without a new build.

## How it was built

I came up with this and decide how it works, and I use it every day on my own server. Most of the code was written with AI
(Claude). Every release has to pass the automatic tests before it goes on my server.

Found something broken? Open an issue and tell me what you did and what happened.

Want to work on the code? Start with [Developing](docs/DEVELOPING.md).

## Support

This is free and stays free. If it makes your evenings better, you can [buy me a coffee on Ko-fi](https://ko-fi.com/ochrisgoldo). And if
you have a second coffee to give, send it to [Storyteller](https://opencollective.com/storyteller).

## License and thanks

[GPL-3.0](LICENSE).

Biggest thanks to the [Storyteller](https://storyteller.sh/) team. Without their work there would be nothing to
play here. It's a separate project (MIT) and not part of this repository.

Thanks also to [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT) and [zip.js](https://github.com/gildas-lormeau/zip.js) (BSD), WordNet
for the dictionary, and the people behind the Literata, Atkinson Hyperlegible and OpenDyslexic fonts (SIL Open Font License).
All notices are in `plugin/*.NOTICE.txt`.
