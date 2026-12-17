"""Build the compact role dictionary used for local density labels."""
from embed import data, order, np, sqlite3, json, gzip

roles = {}
with sqlite3.connect((data/'people.sqlite').as_uri()+'?mode=ro',uri=True) as db:
    ids = np.fromiter((roles.setdefault(r,len(roles)) for r, in db.execute('select role from people order by rowid')),np.int32)
assert len(roles)<65536
with gzip.open(data/'roles.bin.gz','wb') as f:
    f.write(ids[order].astype('<u2').tobytes())
(data/'roles.json').write_text(json.dumps(list(roles)),encoding='utf8')
