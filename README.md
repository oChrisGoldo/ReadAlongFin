# ReadAlongFin

Read and listen to your books at the same time, right inside Jellyfin.

The narrator plays, the words light up as they are spoken, and the pages turn on their own. No second server, no second
login, no second copy of your audiobooks. Just Jellyfin.

No EPUB for a book? The audiobook still gets a proper listening screen with big buttons.

> Heads up: this is not released yet. In the code it still goes by its first name, Gold Read-Along. That name is where
> everybody's places and notes are stored, so it stays until I have a clean way to move them.

## What it does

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
- Three symbols under every cover: EPUB, audiobook, read-along. You can see at a glance what you still need.
- One card per book instead of three.
- Age ratings for books. Books don't come with one, so a kid's account sees everything. Now you can set them, one at a time or a
  whole author at once.

## Pair it with Storyteller

This only exists because of [Storyteller](https://storyteller.sh/). It takes your ebook and your
audiobook and works out exactly when everything is spoken. ReadAlongFin plays the result inside Jellyfin.

So get both. Make your read-along books with Storyteller, drop them in your Jellyfin library, and read along. If you like what
this does, go [support them](https://opencollective.com/storyteller) too.

Already have EPUB 3 books with Media Overlays from somewhere else? Those work as well.

## What you need

- Jellyfin **12.4**. That's the only version I test on.
- The [File Transformation](https://github.com/IAmParadox27/jellyfin-plugin-file-transformation) plugin, 3.0.3 or later.
- A library of the type *Books* with your EPUBs and audiobooks (.m4b, .m4a or .mp3).
- For the voice and text together: read-along books made with Storyteller. [Here is how I make mine](docs/MAKING-READ-ALONGS.md).

Works in the browser and in the Jellyfin Android app. TV apps can't show it, because they don't use Jellyfin's web pages.

## Settings

Dashboard > Plugins > ReadAlongFin. You can switch off every part on its own, no restart needed. The list of books without an
age rating is on the same page.

## Your data

Nothing leaves your server.

| What | Where it is |
| --- | --- |
| Your place in a book | Jellyfin's own preferences, per user |
| Bookmarks, highlights, notes | `plugins/configurations/GoldTV.ReadAlong/marks` |
| Reading history and goals | `plugins/configurations/GoldTV.ReadAlong/history` |
| Age ratings | Jellyfin's own field |

Other users can't read your notes through the plugin, not even admins. Anyone who can open the files on the server can.
Uninstall it and the settings go, but what people wrote stays. Delete a user and their notes and history go too.

## What it can't do

- Open books with DRM.
- Boost the volume on iPhones and iPads. I haven't tried an iPhone at all yet.
- Light up single words when the book only has timing for whole sentences. My [book maker](docs/MAKING-READ-ALONGS.md) adds the words.
- Light up single words in browsers from before 2023. You still get the sentence.
- Run on a new Jellyfin version without a new build.

## How it was built

I came up with this and decide how it works, and I use it every day on my own server. Most of the code was written with AI
(Claude). Every release has to pass the automatic tests before it goes on my server.

Found something broken? Open an issue and tell me what you did and what happened.

Want to work on the code? Start with [Developing](docs/DEVELOPING.md).

## License and thanks

[GPL-3.0](LICENSE).

Biggest thanks to the [Storyteller](https://storyteller.sh/) team. Without their work there would be nothing to
play here. It's a separate project (MIT) and not part of this repository.

Thanks also to [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT) and [zip.js](https://github.com/gildas-lormeau/zip.js) (BSD), WordNet
for the dictionary, and the people behind the Literata, Atkinson Hyperlegible and OpenDyslexic fonts (SIL Open Font License).
All notices are in `plugin/*.NOTICE.txt`.
