# Independent check of a read-along: speech-to-text listens to the original audiobook at random highlighted
# sentences, all through the book, and compares what it hears with the text. Storyteller is not involved.
#   ..\tools\asr\Scripts\python.exe test\diagnostics\spotcheck.py <read-along.epub> <audiobook root> [samples 24]
import html, json, pathlib, random, re, subprocess, sys, zipfile
import numpy as np
from faster_whisper import WhisperModel
sys.stdout.reconfigure(encoding='utf-8')
epub, root, n = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), int(sys.argv[3]) if len(sys.argv) > 3 else 24
z = zipfile.ZipFile(epub)
made = json.loads(z.read('META-INF/gold-readalong.json'))
text, clips = {}, []
for name in z.namelist():
    if re.search(r'\.x?html?$', name):
        s = z.read(name).decode('utf-8', 'replace')
        for m in re.finditer(r'<span\b[^>]*\sid="([^"]+)"[^>]*>', s):
            depth, i = 1, m.end()
            for t in re.finditer(r'<(/?)span\b[^>]*?(/?)>', s[m.end():m.end() + 6000]):
                if t[2]: continue
                depth += -1 if t[1] else 1
                if not depth: i = m.end() + t.start(); break
            text[m[1]] = html.unescape(re.sub(r'<[^>]+>', '', s[m.end():i]))
    elif name.endswith('.smil'):
        for m in re.finditer(r'epub:type="storyteller:matched">\s*<text src="[^"#]*#([^"]+)"/>\s*<audio src="([^"]+)" clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"', z.read(name).decode()):
            clips.append((m[1], m[2].split('/')[-1], float(m[3]), float(m[4])))
from urllib.parse import unquote
files = {k.split('/')[-1]: root / v['file'] for k, v in made['audio'].items()}
words = lambda s: re.findall(r"[a-z0-9]+", s.lower().replace('’', "'").replace("'", ''))
good = [c for c in clips if c[3] - c[2] > 1.5 and len(words(text.get(c[0], ''))) >= 5]
random.seed(7)
step = len(good) / n
picks = [good[int(i * step + random.random() * step)] for i in range(n)]
model = WhisperModel('base.en', device='cpu', compute_type='int8', cpu_threads=6)
bad = 0
for id_, file, a, b in picks:
    pcm = subprocess.run([r'C:\Program Files\Jellyfin\Server\ffmpeg.exe', '-v', 'error', '-ss', f'{max(0, a - 0.3):.2f}', '-t', f'{b - a + 0.6:.2f}', '-i', str(files[unquote(file)]), '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], capture_output=True).stdout
    heard = ' '.join(s.text for s in model.transcribe(np.frombuffer(pcm, np.int16).astype(np.float32) / 32768, beam_size=1)[0])
    want, got = words(text[id_]), words(heard)
    share = sum(1 for w in want if w in got) / len(want)
    ok = share >= 0.6; bad += not ok
    if not ok: print(f'  ?? {a / 3600:.2f} h  {share:.0%}\n     text : {text[id_].strip()[:110]}\n     heard: {heard.strip()[:110]}')
print(f'{epub.stem}: {n - bad}/{n} random sentences are where the read-along says ({picks[0][2] / 3600:.1f}-{picks[-1][2] / 3600:.1f} h)')
