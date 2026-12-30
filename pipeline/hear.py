# Speech recognition for the few places where the maker needs to know what is said, and when (see starts.js).
#   python hear.py < request.json > answer.json
# request: { ffmpeg, language, windows: [{ file, from, to }] }
# answer:  [[{ a, b, words: [[word, begin, end], ...] }, ...], ...]   for each window its stretches of speech, in seconds of the file
#
# A recognizer's own word times are off by a second and more around long pauses. So the sound is cut at its pauses first and
# every stretch is recognized alone: then its first word begins where the voice begins.
# Needs: pip install faster-whisper. The model (140 MB) is fetched once.
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from faster_whisper import WhisperModel

RATE, STEP = 16000, 320      # 20 ms
PAUSE, SHORTEST = 0.32, 0.12 # seconds


def sound(ffmpeg, file, a, b):
    raw = subprocess.run([ffmpeg, '-v', 'error', '-nostdin', '-ss', f'{a:.3f}', '-t', f'{b - a:.3f}', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', str(RATE), '-f', 's16le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).astype(np.float32) / 32768


def stretches(pcm):
    """[begin, end] in samples of everything between pauses."""
    n = len(pcm) // STEP
    if not n:
        return []
    db = 20 * np.log10(np.sqrt((pcm[:n * STEP].reshape(n, STEP) ** 2).mean(axis=1)) + 1e-7)
    loud = db > min(-38, max(-60, np.percentile(db, 95) - 28))
    out, start, quiet = [], None, 0
    for i, x in enumerate(loud):
        if x:
            start = i if start is None else start
            quiet = 0
        elif start is not None:
            quiet += 1
            if quiet * STEP / RATE >= PAUSE:
                out.append((start, i - quiet + 1))
                start, quiet = None, 0
    if start is not None:
        out.append((start, n - quiet))
    return [(a * STEP, b * STEP) for a, b in out if (b - a) * STEP / RATE >= SHORTEST]


def main():
    q = json.load(sys.stdin)
    language = q.get('language') or 'en'
    # several short stretches at a time, on about two thirds of the processor
    team = max(1, (os.cpu_count() or 4) // 6)
    model = WhisperModel('base.en' if language == 'en' else 'base', device='cpu', compute_type='int8', cpu_threads=4, num_workers=team)
    pad = np.zeros(RATE // 4, np.float32)

    def recognize(job):
        pcm, at, end = job
        words = []
        for s in model.transcribe(np.concatenate([pad, pcm, pad]), language=language, beam_size=3, word_timestamps=True, condition_on_previous_text=False)[0]:
            for x in s.words or []:
                t0, t1 = (min(end, max(at, at - 0.25 + t)) for t in (x.start, x.end))
                words.append([x.word.strip(), round(t0, 3), round(t1, 3)])
        if words:
            words[0][1] = round(at, 3)
        return {'a': round(at, 3), 'b': round(end, 3), 'words': words}

    def listen(w):
        pcm = sound(q['ffmpeg'], w['file'], w['from'], w['to'])
        return [recognize((pcm[a:b], w['from'] + a / RATE, w['from'] + b / RATE)) for a, b in stretches(pcm)]

    with ThreadPoolExecutor(team) as pool:
        json.dump(list(pool.map(listen, q['windows'])), sys.stdout)


main()
