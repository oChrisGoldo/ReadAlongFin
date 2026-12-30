# Making read-alongs

A read-along is an EPUB that knows when each of its sentences, and each word in them, is spoken. The plugin plays it; this page is about making one
from an EPUB and an audiobook that you own.

You can skip all of this if your books already have Media Overlays.

## What you need

- A PC with Node.js 22 or later. I run it on Windows and have not tried anything else.
- An NVIDIA graphics card with about 4.2 GB of free memory. The alignment runs on it: about one minute per hour of audio.
- `ffprobe`, which comes with Jellyfin.
- The alignment tool of the [Storyteller](https://storyteller.sh/) project, the npm package `@storyteller-platform/align`. Storyteller's server, website and
  phone apps are not needed, and a finished read-along needs nothing of it any more.
- The EPUB, without DRM, and the unabridged audiobook of the **same** book.

## How it works

1. It looks through the audiobook and ebook folders and pairs what belongs together, by title, author and length.
2. The alignment tool finds out when each sentence is spoken, and in a second pass when each word is.
3. The result is checked. With 90% or more of the sentences matched it is published. Otherwise it is held, with the reason in a
   report, and you decide.
4. If you have a language model at home, it reads the book and makes a list of its people (optional, about a minute for each
   hour of audio).
5. What is published is small, about 2 MB: text and timings. The narration stays in your audiobook file and is streamed from
   there, so there is no second copy.

Your originals are only ever read.

## Setting it up

The easy way is Storyteller itself: let it make the read-along, download the EPUB, put it into your Jellyfin library. Done.

What is described here is my own book maker. It uses only Storyteller's alignment tool, runs on the PC with the books, and makes
small files that stream the narration from your audiobook. It was written for my PC, so expect to look things up. In the folder of
this project:

    npm ci
    npm install --no-save @storyteller-platform/align
    node pipeline/readalong.mjs scan --config config.json

The settings file (`config.json`):

| Key | Meaning |
| --- | --- |
| `audiobooks`, `ebooks` | folders to look through |
| `library` | where finished read-alongs go; make it a Jellyfin library of the type *Books* |
| `work` | reports and temporary files |
| `ffprobe`, `stalign` | the two tools |
| `hear` | python.exe with `faster-whisper`; listens once more to where chapters begin (optional) |
| `ai` | `{ "url": "http://127.0.0.1:11434", "model": "qwen3.5:9b" }`, an [Ollama](https://ollama.com) server for the list of people (optional) |
| `skip` | words in EPUB file names to leave out |
| `freeCardMB` | graphics memory that has to be free before it starts (4200) |
| `waitForStreams` | wait while the card converts a video for somebody (on) |

The path of a config file goes behind every command: `--config config.json`.

In the plugin's settings, enter the audiobook folder under *Audiobook folders*, as the server sees it. Only files in these folders are ever sent.

## Commands

    node pipeline/readalong.mjs scan                    what is ready, made, held or missing
    node pipeline/readalong.mjs make --only "title"     make one book now
    node pipeline/readalong.mjs accept --only "title"   publish a held book after looking at it
    node pipeline/readalong.mjs words --only "title"    add word times to a book made before there were any
    node pipeline/readalong.mjs who --only "title"      make the list of its people
    node pipeline/readalong.mjs auto                    make what is new; for a scheduled task

## When a book is held

- **Abridged recordings** leave out sentences, so too few match.
- **Another edition** of the text: look for the EPUB of the same publisher and year.
- **DRM**: such an EPUB cannot be read by anything here.

Moving or renaming an audiobook breaks the link to its read-along. Make it again, or move it back.
