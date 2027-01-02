// Bundle entry: exposes the reader API and the Jellyfin Web player plugin.
import './former.js'
import { openReader } from './reader.js'
import { openRemote, openBlob } from './loader.js'
import { LocalStore, JellyfinStore } from './store.js'
import { buildTimeline } from './timeline.js'
import { createPlayerClass } from './jellyfin.js'
import { openAudiobook, storeStartingAt, bylineOf, bookName } from './audiobook.js'
import { notesOf } from './server.js'

export const VERSION = '0.12.0'

const api = { VERSION, openReader, openRemote, openBlob, LocalStore, JellyfinStore, buildTimeline, openAudiobook, storeStartingAt, people: bylineOf, bookName, notesOf }
api.createPlayerClass = () => createPlayerClass({ loadApi: async () => api })
globalThis.ReadAlongFin = api
// jellyfin-web's pluginManager awaits window[name]() and constructs the returned class.
// The head-injected stub (player-entry.js) normally defines it first and loads this
// bundle on demand; when the bundle is loaded directly it provides the player itself.
globalThis.ReadAlongFinPlayer ??= async () => api.createPlayerClass()
export default api
