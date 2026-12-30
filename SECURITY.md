# Security

Found a way to read somebody else's notes, reach files you should not reach, or break into a server through this plugin? Please don't
open a public issue. Use **Security > Report a vulnerability** on this repository, so only I can see it. I'll answer as soon as I can.

Only the newest version gets fixes.

How it is meant to work, so you know what counts as a hole:

- Every address of the plugin needs a signed-in user, except the reader's own script and fonts, which hold nothing private.
- A user only gets books they can see in Jellyfin. Library access and age limits apply.
- An EPUB can name an audio file, but only audio files next to it or inside the folders an administrator listed are ever sent.
- Scripts inside an EPUB never run, and a page of a book cannot load anything from the internet.
- Notes and history are private to each user. Administrators see how many there are, not what they say. Whoever can open the
  server's files can read them.
