# Diagnostic, read-only: what Gold TV recorded about reading: last places, reader positions, recent activity, devices.
import pathlib, sqlite3, sys
sys.stdout.reconfigure(encoding='utf-8')
c = sqlite3.connect(pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else r'C:\ProgramData\Jellyfin\Server\data\jellyfin.db').as_uri() + '?mode=ro', uri=True)
print('--- user data of books')
for r in c.execute("select b.Name, u.LastPlayedDate, u.PlaybackPositionTicks, u.Played, u.PlayCount from UserData u join BaseItems b on b.Id=u.ItemId where b.Type like '%.Book' order by u.LastPlayedDate desc limit 12"): print(' ', r)
tables = [t for t, in c.execute("select name from sqlite_master where type='table'")]
t = next((x for x in tables if 'CustomItemDisplay' in x), None)
if t:
    cols = [r[1] for r in c.execute(f'pragma table_info({t})')]
    print('--- reader positions', cols)
    for r in c.execute(f"select * from {t} where Client='GoldReadAlong' and Key='position'"): print(' ', str(dict(zip(cols, r)))[:420])
print('--- activity')
for r in c.execute('select DateCreated, Name, ShortOverview from ActivityLogs order by DateCreated desc limit 14'): print(' ', r)
print('--- devices')
for r in c.execute('select DateLastActivity, AppName, AppVersion, DeviceName from Devices order by DateLastActivity desc limit 8'): print(' ', r)
