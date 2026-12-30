// Finding a saved place again. The book may have been replaced since: Jellyfin derives an item's id from its
// path, so a new edition under the same file name inherits the old place, and with it a time that may lie
// beyond the end, a sentence that no longer exists, or timings of another recording.

const keyOf = e => e ? `${e.textPath}#${e.fragment}` : null
const AGREE = 300 // seconds: up to here a moved sentence means new timings for the same recording

/**
 * @param {import('./timeline.js').Timeline} timeline
 * @param {{track:string, time:number, entry:string|null}|undefined} n  the narration part of a saved place
 * @returns {{track:string, time:number}|null}  where that is in the book as it is now; null: not to be found
 */
export function findPlace(timeline, n) {
    if (!n) return null
    const track = timeline.tracks.find(t => t.path === n.track)
    const at = track && timeline.atTrackTime(track.index, n.time)
    // the normal case: that second still belongs to that sentence
    if (at && keyOf(timeline.entries[at.index]) === n.entry) return { track: track.path, time: n.time }
    const inRange = track && n.time <= track.duration + 1
    const i = n.entry == null ? undefined : timeline.byText.get(n.entry)
    if (i === undefined) return inRange ? { track: track.path, time: n.time } : null
    const e = timeline.entries[i]
    if (inRange && e.track === track.index && Math.abs(e.begin - n.time) < AGREE) return { track: track.path, time: n.time }
    // another recording: the sentence is what the reader saw
    return { track: timeline.tracks[e.track].path, time: e.begin + 0.001 }
}
