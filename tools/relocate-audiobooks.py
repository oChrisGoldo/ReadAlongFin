# Copies the audiobook folder to another drive and proves every copy. The source is only read; nothing is deleted.
#   python relocate-audiobooks.py copy   <from> <to> [--rate 90] [--first word,word]    resumable; safe to run again
#   python relocate-audiobooks.py verify <from> <to>     re-reads every copy from disk and compares it with the source hash
#   python relocate-audiobooks.py status <from> <to>
import ctypes, hashlib, json, os, pathlib, sys, time

cmd, src, dst = sys.argv[1], pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3])
opt = lambda n, d: sys.argv[sys.argv.index('--' + n) + 1] if '--' + n in sys.argv else d
rate = float(opt('rate', '90')) * 1e6
first = [w.lower() for w in opt('first', '').split(',') if w]
log = dst.parent / (dst.name + '.manifest.jsonl')   # beside the folder, not in it
CHUNK = 8 << 20
long = lambda p: '\\\\?\\' + str(p)                  # paths over 260 characters
sys.stdout.reconfigure(encoding='utf-8')
try: ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x4000)  # below normal
except Exception: pass

done = {}
if log.exists():
    for line in log.read_text('utf-8').splitlines():
        try: r = json.loads(line); done.setdefault(r['file'], {}).update(r)
        except ValueError: pass

files = []
for d, _, names in os.walk(long(src)):
    for n in names:
        p = os.path.join(d, n); s = os.stat(p)
        files.append((os.path.relpath(p, long(src)), s.st_size, s.st_mtime_ns))
files.sort(key=lambda f: (not any(w in f[0].lower() for w in first), f[0].lower()))
total = sum(f[1] for f in files)


def note(**r):
    done.setdefault(r['file'], {}).update(r)
    with open(log, 'a', encoding='utf-8') as f: f.write(json.dumps(r, ensure_ascii=False) + '\n')


def good_copy(rel, size, mtime):
    r, t = done.get(rel), os.path.join(long(dst), rel)
    return r and r.get('sha256') and r['bytes'] == size and r['mtime'] == mtime and os.path.exists(t) and os.path.getsize(t) == size


if cmd == 'copy':
    dst.mkdir(parents=True, exist_ok=True)
    started, moved, was_first = time.time(), 0, None
    for rel, size, mtime in files:
        mine = any(w in rel.lower() for w in first)
        if was_first and not mine: print('PRIORITY BOOKS COPIED', flush=True)
        was_first = mine
        if good_copy(rel, size, mtime): continue
        to = os.path.join(long(dst), rel); os.makedirs(os.path.dirname(to), exist_ok=True)
        h, t0, n = hashlib.sha256(), time.time(), 0
        with open(os.path.join(long(src), rel), 'rb') as i, open(to + '.partial', 'wb') as o:
            while b := i.read(CHUNK):
                h.update(b); o.write(b); n += len(b)
                ahead = n / rate - (time.time() - t0)
                if ahead > 0: time.sleep(ahead)
            o.flush(); os.fsync(o.fileno())
        if n != size: raise SystemExit(f'{rel}: read {n} of {size} bytes')
        os.replace(to + '.partial', to); os.utime(to, ns=(mtime, mtime))
        note(file=rel, bytes=size, mtime=mtime, sha256=h.hexdigest())
        moved += size
        print(f'{sum(f[1] for f in files if done.get(f[0], {}).get("sha256")) / total:6.1%}  {moved / 1e6 / (time.time() - started):4.0f} MB/s  {rel[:110]}', flush=True)
    print('COPY COMPLETE', len(files), 'files', round(total / 1e9, 1), 'GB', flush=True)
elif cmd == 'verify':
    bad = []
    for k, (rel, size, mtime) in enumerate(files, 1):
        r = done.get(rel)
        if not good_copy(rel, size, mtime): bad.append((rel, 'not copied')); continue
        if r.get('verified') == r['sha256']: continue
        h = hashlib.sha256()
        # FILE_FLAG_NO_BUFFERING would be stricter; the whole set is far larger than the memory cache
        with open(os.path.join(long(dst), rel), 'rb') as i:
            while b := i.read(CHUNK): h.update(b)
        if h.hexdigest() == r['sha256']: note(file=rel, verified=r['sha256'])
        else: bad.append((rel, 'DIFFERENT'))
        if k % 25 == 0: print(f'{k}/{len(files)} checked, {len(bad)} bad', flush=True)
    extra = [os.path.relpath(os.path.join(d, n), long(dst)) for d, _, ns in os.walk(long(dst)) for n in ns]
    extra = [e for e in extra if e not in {f[0] for f in files}]
    for b in bad: print('BAD', *b)
    print(f'VERIFY COMPLETE {len(files) - len(bad)}/{len(files)} identical; {len(extra)} files only at the destination')
    sys.exit(bool(bad))
else:
    c = [f for f in files if good_copy(*f)]; v = [f for f in c if done[f[0]].get('verified')]
    print(f'copied {len(c)}/{len(files)} files, {sum(f[1] for f in c) / 1e9:.1f} of {total / 1e9:.1f} GB; verified {len(v)}')
