// Where things are on this PC, for the tools and tests. What differs from the values below goes into local.json beside
// this file, which is not published: { "books": "H:\\Books", "jellyfin": "...", "jellyfinData": "...", "backups": "..." }
// tools/local.ps1 is the same for the PowerShell scripts.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url)), file = join(here, 'local.json')
const local = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}

/** The folder around the source: test server, test books, logs. */
export const DEV = local.dev ?? dirname(here)
/** The folder of Jellyfin's program, with its ffmpeg. */
export const JELLYFIN = local.jellyfin ?? 'C:\\Program Files\\Jellyfin\\Server'
/** Real books, only read. */
export const BOOKS = local.books ?? join(DEV, 'books')
