# Reads a Jellyfin database without changing it (used by deploy.ps1; works while Jellyfin runs).
#   python jellyfin-db.py counts <jellyfin.db>           items per type, and watch-history rows, as JSON
#   python jellyfin-db.py backup <jellyfin.db> <copy>    consistent copy through SQLite's online backup, then checked
#   python jellyfin-db.py books  <jellyfin.db>           the books Jellyfin knows
import hashlib, json, pathlib, sqlite3, sys

cmd, path = sys.argv[1], pathlib.Path(sys.argv[2]).resolve()
db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=30)


def counts(c):
    out = {t.split('.')[-1]: n for t, n in c.execute('select Type, count(*) from BaseItems group by Type')}
    rows = c.execute('select ItemId, UserId, PlayCount, Played, PlaybackPositionTicks from UserData order by 1, 2, 3, 4, 5').fetchall()
    out['watchHistoryRows'] = len(rows)
    out['watchHistoryPlayed'] = sum(1 for r in rows if r[3])
    out['watchHistoryHash'] = hashlib.sha256(repr(rows).encode()).hexdigest()[:16]
    # the ids of everything that can be watched: they must survive an update
    ids = c.execute("select Id from BaseItems where Type like '%.Movie' or Type like '%.Episode' or Type like '%.Series' or Type like '%.Video' order by 1").fetchall()
    out['videoIdsHash'] = hashlib.sha256(repr(ids).encode()).hexdigest()[:16]
    return out


if cmd == 'counts':
    print(json.dumps(counts(db)))
elif cmd == 'books':
    for row in db.execute("select DateCreated, Name, Path from BaseItems where Type like '%.Book' order by 1"):
        print(*row, sep=' | ')
elif cmd == 'backup':
    copy = sqlite3.connect(sys.argv[3])
    db.backup(copy)
    ok = copy.execute('pragma integrity_check').fetchone()[0]
    print(f'database copy: {ok}, {pathlib.Path(sys.argv[3]).stat().st_size / 1e6:.0f} MB')
    copy.close()
    sys.exit(ok != 'ok')
