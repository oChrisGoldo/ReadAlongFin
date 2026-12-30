# Diagnostic, read-only: which watch-history rows differ between a backup and the live database.
#   python history-diff.py <backup.db> <live.db>
import pathlib, sqlite3, sys
def load(p):
    c = sqlite3.connect(pathlib.Path(p).resolve().as_uri() + '?mode=ro', uri=True)
    cols = [r[1] for r in c.execute('pragma table_info(UserData)')]
    rows = {}
    for r in c.execute('select * from UserData'):
        d = dict(zip(cols, r)); rows[(d['ItemId'], d['UserId'], d.get('CustomDataKey'))] = d
    names = {i: (t.split('.')[-1], n) for i, t, n in c.execute('select Id, Type, Name from BaseItems')}
    return cols, rows, names
cols, a, na = load(sys.argv[1]); _, b, nb = load(sys.argv[2])
print('columns:', ', '.join(cols)); print('rows:', len(a), '->', len(b), '| only in backup:', len(a.keys() - b.keys()), '| only live:', len(b.keys() - a.keys()))
for k in sorted(a.keys() - b.keys())[:10]: print('  gone', na.get(k[0]), k[2], {c: a[k][c] for c in ('PlayCount', 'Played', 'PlaybackPositionTicks', 'LastPlayedDate')})
for k in sorted(b.keys() - a.keys())[:10]: print('  new ', nb.get(k[0]), k[2], {c: b[k][c] for c in ('PlayCount', 'Played', 'PlaybackPositionTicks', 'LastPlayedDate')})
n = 0
for k in a.keys() & b.keys():
    d = {c: (a[k][c], b[k][c]) for c in cols if a[k][c] != b[k][c]}
    if d:
        n += 1
        if n <= 10: print('  changed', nb.get(k[0]), d)
print('changed rows:', n)
