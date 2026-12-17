"""Serve the built site, compressed point data, and paginated biographies locally."""

import argparse
from contextlib import closing
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import shutil
import sqlite3
import urllib.request
from urllib.parse import parse_qs, urlsplit
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data'
PAGE_SIZE = 24


def metadata():
    return json.loads((DATA / 'meta.json').read_text(encoding='utf-8'))


def people(query):
    meta = metadata()
    region = next((item for item in meta['regions'] if item['key'] == query['region'][0]), None)
    if region is None:
        raise ValueError('Unknown region.')
    start, end = int(query['start'][0]), int(query['end'][0])
    if not meta['minYear'] <= start <= end <= meta['maxYear']:
        raise ValueError('Invalid birth year range.')
    ids = region['ids']
    filters = ['birth BETWEEN ? AND ?']
    params = [start, end]
    if region['key'] != 'world':
        filters.append(f"region IN ({','.join('?' for _ in ids)})")
        params.extend(ids)
    groups = [int(value) for value in query['groups'][0].split(',')]
    if not all(0 <= value < len(meta['groups']) for value in groups):
        raise ValueError('Unknown occupation group.')
    filters.append(f"occupation IN ({','.join('?' for _ in groups)})")
    params.extend(groups)
    edition = query['edition'][0]
    if edition == '20plus':
        filters.append('edition_count >= 20')
    elif edition == 'single':
        filters.append('edition_count = 1')
    elif edition != 'all':
        filters.append('(editions & ?) != 0')
        params.append(1 << meta['editions'].index(edition))
    if query.get('exact', ['0'])[0] == '1':
        filters.append('approximate = 0')
    page = max(0, min(100000, int(query.get('page', ['0'])[0])))
    params.extend((PAGE_SIZE + 1, page * PAGE_SIZE))
    statement = ('SELECT qid, name, birth, approximate, birth_min AS birthMin, birth_max AS birthMax, '
                 'occupation, role, edition_count AS editionCount FROM people WHERE ' + ' AND '.join(filters)
                 + ' ORDER BY birth, rowid LIMIT ? OFFSET ?')
    with closing(sqlite3.connect((DATA / 'people.sqlite').as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        rows = [dict(row) for row in db.execute(statement, params)]
    for row in rows:
        if not re.fullmatch(r'Q\d+', row['qid']):
            row['qid'] = None
    return {'people': rows[:PAGE_SIZE], 'more': len(rows) > PAGE_SIZE}


class Handler(SimpleHTTPRequestHandler):
    def get_file(self, file, content_type, encoding=None):
        with file.open('rb') as source:
            info = file.stat()
            etag = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
            if self.headers.get('If-None-Match') == etag:
                self.send_response(304)
                self.send_header('ETag', etag)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(info.st_size))
            self.send_header('Cache-Control', 'private, no-cache')
            self.send_header('ETag', etag)
            if encoding:
                self.send_header('Content-Encoding', encoding)
            self.end_headers()
            shutil.copyfileobj(source, self.wfile)

    def do_GET(self):
        url = urlsplit(self.path)
        try:
            if url.path == '/dataset/meta.json':
                self.get_file(DATA / 'meta.json', 'application/json')
            elif url.path == '/dataset/points.bin':
                self.get_file(DATA / 'points.bin.gz', 'application/octet-stream', 'gzip')
            elif url.path == '/dataset/point-ids.bin':
                self.get_file(DATA / 'point-ids.bin.gz', 'application/octet-stream', 'gzip')
            elif url.path in ('/dataset/atlas.bin', '/dataset/roles.bin', '/dataset/graph-only.bin'):
                self.get_file(DATA / (Path(url.path).name + '.gz'), 'application/octet-stream', 'gzip')
            elif url.path == '/dataset/roles.json':
                self.get_file(DATA / 'roles.json', 'application/json')
            elif re.fullmatch(r'/dataset/neighbors/[0-9]+\.bin', url.path):
                self.get_file(DATA / 'neighbors' / (Path(url.path).name + '.gz'), 'application/octet-stream', 'gzip')
            elif url.path == '/api/search':
                term = parse_qs(url.query)['q'][0].strip()[:100]
                if len(term) < 2:
                    raise ValueError()
                with closing(sqlite3.connect((DATA / 'people.sqlite').as_uri() + '?mode=ro', uri=True)) as db:
                    rows = db.execute("""SELECT rowid,name,birth FROM people
                        WHERE instr(lower(name), lower(?)) > 0
                        ORDER BY length(name), name LIMIT 12""", (term,)).fetchall()
                body = json.dumps(rows).encode()
                self.send_response(200)
                self.send_header('Content-Type','application/json')
                self.send_header('Content-Length',str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            elif url.path == '/dataset/locations.bin':
                self.get_file(DATA / 'locations.bin.gz', 'application/octet-stream', 'gzip')
            elif url.path == '/api/person':
                rowid = int(parse_qs(url.query)['id'][0])
                with closing(sqlite3.connect((DATA / 'people.sqlite').as_uri() + '?mode=ro', uri=True)) as db:
                    db.row_factory = sqlite3.Row
                    row = db.execute('SELECT qid, name, birth, death, approximate, birth_min, birth_max, role, edition_count FROM people WHERE rowid = ?', (rowid,)).fetchone()
                if row is None:
                    self.send_error(404, 'Person not found')
                    return
                body = json.dumps(dict(row), ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            elif url.path == '/api/wiki':
                qid = parse_qs(url.query)['id'][0]
                if not re.fullmatch(r'Q\d+', qid):
                    raise ValueError('Invalid Wikidata ID.')
                request = urllib.request.Request(f'https://www.wikidata.org/wiki/Special:EntityData/{qid}.json', headers={'User-Agent': 'WikiVis prototype/1.0 (local research visualization)'})
                with urllib.request.urlopen(request, timeout=8) as response:
                    entity = json.load(response)['entities'][qid]
                links = entity.get('sitelinks', {})
                options = [item for key, item in links.items() if key.endswith('wiki') and key not in ('commonswiki', 'specieswiki')]
                preferred = links.get('enwiki') or (options[0] if options else None)
                url = None
                if preferred:
                    language = preferred['site'][:-4]
                    url = f"https://{language}.wikipedia.org/wiki/{quote(preferred['title'].replace(' ', '_'))}"
                body = json.dumps({'url': url}).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            elif url.path == '/api/people':
                body = json.dumps(people(parse_qs(url.query)), ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                super().do_GET()
        except FileNotFoundError:
            self.send_error(404, 'Run npm run prepare-data to build the dataset.')
        except (ValueError, KeyError):
            self.send_error(400, 'Invalid biography filters.')
        except (OSError, TimeoutError):
            self.send_error(502, 'Could not load the Wikipedia link.')
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=4173)
    options = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', options.port), partial(Handler, directory=ROOT / 'dist')) as server:
        print(f'Wikivis running at http://127.0.0.1:{options.port}', flush=True)
        server.serve_forever()
