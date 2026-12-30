# Diagnostic, read-only: which films, episodes and series are only in the backup or only in the live database,
# and whether their files exist on disk.
#   python items-diff.py <backup.db> <live.db>
import os, pathlib, sqlite3, sys
def load(p):
    c = sqlite3.connect(pathlib.Path(p).resolve().as_uri() + '?mode=ro', uri=True)
    return c, {r[0]: r[1:] for r in c.execute("select Id, Type, Name, Path, SeriesName, DateCreated, IsVirtualItem from BaseItems where Type like '%.Movie' or Type like '%.Episode' or Type like '%.Series' or Type like '%.Season' or Type like '%.Video'")}
ca, a = load(sys.argv[1]); cb, b = load(sys.argv[2])
livepaths = {v[2]: k for k, v in b.items() if v[2]}
for label, x, y in (('ONLY IN BACKUP', a, b), ('ONLY LIVE', b, a)):
    ids = sorted(x.keys() - y.keys(), key=lambda k: (x[k][3] or '', x[k][2] or ''))
    print(label, len(ids))
    for k in ids[:40]:
        t, name, path, series, made, virtual = x[k]
        played = ca.execute('select count(*) from UserData where ItemId=? and (Played=1 or PlaybackPositionTicks>0)', (k,)).fetchone()[0]
        print(' ', t.split('.')[-1], '|', series or '', '|', name, '| virtual' if virtual else '', '| file:', path, '| on disk:', bool(path) and os.path.exists(path), '| same path live:', path in livepaths if label.startswith('ONLY IN') else '', '| watched rows:', played, '| added:', (made or '')[:16])
