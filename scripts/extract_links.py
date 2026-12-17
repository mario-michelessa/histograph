"""Extract an English person-to-person graph from a pinned Wikimedia SQL snapshot.

Requires Python 3.11+, DuckDB, and the .NET 7 SDK (the SQL streaming helper).
Run with --download-only to fetch and verify inputs without building the graph.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
TABLES = ('page_props', 'page', 'redirect', 'linktarget', 'pagelinks')
USER_AGENT = 'HistographResearch/0.1 (bulk Wikipedia biography graph extraction)'
DOWNLOAD_BASE = 'https://dumps.wikimedia.org'
DOWNLOAD_WORKERS = 3
LOCK = threading.Lock()


def log(message):
    with LOCK:
        print(time.strftime('%Y-%m-%d %H:%M:%S'), message, flush=True)


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False), encoding='utf-8')
    temporary.replace(path)


def request(url, **headers):
    return urllib.request.urlopen(urllib.request.Request(
        url, headers={'User-Agent': USER_AGENT, **headers}), timeout=90)


def retry_delay(error, attempt):
    if getattr(error, 'code', None) in (429, 503):
        retry_after = error.headers.get('Retry-After', '')
        return max(30, min(60, int(retry_after))) if retry_after.isdigit() else 60
    return min(attempt * 2, 15)


def download_file(folder, name, info):
    target = folder / name
    partial = folder / (name + '.part')
    verified = folder / (name + '.verified.json')
    expected = info['size']
    if target.exists() and target.stat().st_size == expected:
        if verified.exists() and json.loads(verified.read_text()) == info:
            log(f'{name}: already verified')
            return
        candidate = target
    else:
        candidate = partial
        last_log = 0
        for attempt in range(1, 9):
            offset = partial.stat().st_size if partial.exists() else 0
            if offset > expected:
                raise ValueError(f'{partial} is larger than the advertised dump')
            if offset == expected:
                break
            try:
                # Explicit ranges also allow safe continuation after network interruptions.
                with request(DOWNLOAD_BASE + info['url'],
                             Range=f'bytes={offset}-{expected - 1}') as response:
                    content_range = response.headers.get('Content-Range', '')
                    if response.status != 206 or not content_range.startswith(f'bytes {offset}-'):
                        raise ValueError(f'Server did not honor range for {name}: {response.status}')
                    with partial.open('ab') as output:
                        while chunk := response.read(4 * 1024 * 1024):
                            output.write(chunk)
                            offset += len(chunk)
                            if offset > expected:
                                raise ValueError(f'Server sent too much data for {name}')
                            now = time.monotonic()
                            if now - last_log > 20:
                                log(f'{name}: {offset / expected:.1%} ({offset / 1e9:.2f}/{expected / 1e9:.2f} GB)')
                                last_log = now
                if offset != expected:
                    raise OSError(f'Incomplete response: {offset}/{expected}')
                break
            except (OSError, ValueError) as error:
                log(f'{name}: attempt {attempt} failed: {error}')
                if attempt == 8:
                    raise
                time.sleep(retry_delay(error, attempt))
        if partial.stat().st_size != expected:
            raise ValueError(f'Incomplete download: {name}')
    with candidate.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha1').hexdigest()
    if digest != info['sha1']:
        raise ValueError(f'SHA1 mismatch for {candidate}; retained for inspection')
    if candidate != target:
        candidate.replace(target)
    write_json(verified, info)
    log(f'{name}: SHA1 verified')


def download_segmented(folder, name, info):
    """Three bounded range transfers, preserving any existing sequential prefix."""
    target = folder / name
    verified = folder / (name + '.verified.json')
    if target.exists():
        return download_file(folder, name, info)
    prefix = folder / (name + '.part')
    plan_path = folder / (name + '.ranges.json')
    if plan_path.exists():
        plan = json.loads(plan_path.read_text())
        if plan['input'] != info:
            raise ValueError(f'Changed range-plan input for {name}')
    else:
        prefix_size = prefix.stat().st_size if prefix.exists() else 0
        if prefix_size > info['size']:
            raise ValueError(f'Oversized partial file: {prefix}')
        chunk_size = 256 * 1024 * 1024
        plan = {'input': info, 'prefix_size': prefix_size,
                'ranges': [[start, min(start + chunk_size, info['size']) - 1]
                           for start in range(prefix_size, info['size'], chunk_size)]}
        write_json(plan_path, plan)

    def segment(bounds):
        start, end = bounds
        part = folder / f'{name}.range-{start}-{end}'
        expected = end - start + 1
        for attempt in range(1, 9):
            size = part.stat().st_size if part.exists() else 0
            if size == expected:
                return part
            if size > expected:
                raise ValueError(f'Oversized range: {part}')
            try:
                attempt_started = time.monotonic()
                with request(DOWNLOAD_BASE + info['url'],
                             Range=f'bytes={start + size}-{end}') as response:
                    if response.status != 206 or not response.headers.get('Content-Range', '').startswith(f'bytes {start + size}-{end}/'):
                        raise ValueError('Range response does not match requested bytes')
                    with part.open('ab') as output:
                        while chunk := response.read1(4 * 1024 * 1024):
                            output.write(chunk)
                            size += len(chunk)
                            if size > expected:
                                raise ValueError('Oversized range response')
                            if time.monotonic() - attempt_started > 180 and size < expected:
                                raise TimeoutError('Range transfer exceeded three minutes; reconnecting from saved offset')
                if size != expected:
                    raise OSError(f'Incomplete range: {size}/{expected}')
            except (OSError, ValueError) as error:
                log(f'{name} range {start}: attempt {attempt} failed: {error}')
                if attempt == 8:
                    raise
                time.sleep(retry_delay(error, attempt))
        return part

    log(f'{name}: resuming {plan["prefix_size"] / 1e9:.2f} GB prefix with up to {DOWNLOAD_WORKERS} range transfers')
    parts = []
    completed_bytes = plan['prefix_size']
    with ThreadPoolExecutor(max_workers=DOWNLOAD_WORKERS) as pool:
        futures = [pool.submit(segment, bounds) for bounds in plan['ranges']]
        for bounds, future in zip(plan['ranges'], futures):
            parts.append(future.result())
            completed_bytes += bounds[1] - bounds[0] + 1
            log(f'{name}: verified-length ranges {completed_bytes / info["size"]:.1%}')
    assembled = folder / (name + '.assembled')
    digest = hashlib.sha1()
    with assembled.open('wb') as output:
        if plan['prefix_size']:
            with prefix.open('rb') as source:
                remaining = plan['prefix_size']
                while remaining:
                    chunk = source.read(min(4 * 1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError('Sequential prefix was truncated')
                    output.write(chunk)
                    digest.update(chunk)
                    remaining -= len(chunk)
        for part in parts:
            with part.open('rb') as source:
                while chunk := source.read(4 * 1024 * 1024):
                    output.write(chunk)
                    digest.update(chunk)
    if assembled.stat().st_size != info['size'] or digest.hexdigest() != info['sha1']:
        raise ValueError(f'Size/SHA1 mismatch for {assembled}')
    assembled.replace(target)
    write_json(verified, info)
    for part in parts:
        part.unlink()
    prefix.unlink(missing_ok=True)
    plan_path.unlink()
    log(f'{name}: SHA1 verified')


def get_manifest(folder, snapshot):
    manifest_path = folder / 'dumpstatus.json'
    if not manifest_path.exists():
        with request(f'https://dumps.wikimedia.org/enwiki/{snapshot}/dumpstatus.json') as response:
            write_json(manifest_path, json.load(response))
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    files = {}
    for job in manifest['jobs'].values():
        for name, info in job.get('files', {}).items():
            for table in TABLES:
                if name == f'enwiki-{snapshot}-{table}.sql.gz':
                    if job['status'] != 'done' or not info.get('sha1'):
                        raise ValueError(f'The {table} dump is not complete')
                    files[table] = (name, info)
    if set(files) != set(TABLES):
        raise ValueError(f'Missing dump tables: {set(TABLES) - set(files)}')
    return files


def prepare_people(folder, people):
    fingerprint = {'path': str(people.resolve()), 'size': people.stat().st_size,
                   'mtime_ns': people.stat().st_mtime_ns}
    stamp = folder / 'people-source.json'
    if stamp.exists():
        if json.loads(stamp.read_text()) != fingerprint:
            raise ValueError('People database changed. Use a new output directory.')
        return
    with sqlite3.connect(people.resolve().as_uri() + '?mode=ro', uri=True) as db, \
            (folder / 'people.csv.tmp').open('w', encoding='utf-8', newline='') as output, \
            (folder / 'person-ids.tsv.tmp').open('w', encoding='utf-8', newline='') as ids:
        writer = csv.writer(output)
        writer.writerow(('person_id', 'qid', 'name', 'birth', 'death', 'occupation', 'region',
                         'continent', 'country', 'polity', 'original_enwiki'))
        seen = set()
        for row in db.execute('SELECT rowid, qid, name, birth, death, occupation, region, '
                              'continent, country, polity, (editions & 1) != 0 FROM people ORDER BY rowid'):
            person_id, qid = row[:2]
            if not re.fullmatch(r'Q[1-9][0-9]*', qid) or qid in seen:
                raise ValueError(f'Invalid or duplicate person QID: {qid}')
            seen.add(qid)
            writer.writerow(row)
            ids.write(f'{qid[1:]}\t{person_id}\n')
    (folder / 'people.csv.tmp').replace(folder / 'people.csv')
    (folder / 'person-ids.tsv.tmp').replace(folder / 'person-ids.tsv')
    write_json(stamp, fingerprint)
    log(f'Prepared all {len(seen):,} people (including undated people)')


def sql_string(value):
    return "'" + str(value).replace("'", "''") + "'"


def export_graph(folder, snapshot, files, extractor_hash):
    import duckdb
    log('Deduplicating directed links and exporting the graph')
    db = duckdb.connect(str(folder / 'graph.duckdb'))
    db.execute("SET memory_limit='4GB'")
    db.execute('SET threads=4')
    db.execute(f'SET temp_directory={sql_string(folder / "duckdb-temp")}')
    db.execute('SET preserve_insertion_order=false')
    people_types = {'person_id': 'INTEGER', 'qid': 'VARCHAR', 'name': 'VARCHAR', 'birth': 'INTEGER',
                    'death': 'INTEGER', 'occupation': 'INTEGER', 'region': 'INTEGER',
                    'continent': 'INTEGER', 'country': 'INTEGER', 'polity': 'INTEGER',
                    'original_enwiki': 'BOOLEAN'}
    db.execute('CREATE OR REPLACE TABLE people AS SELECT * FROM read_csv(?, header=true, '
               'auto_detect=false, delim=\',\', quote=\'"\', escape=\'"\', columns=?)',
               [str(folder / 'people.csv'), people_types])
    db.execute("CREATE OR REPLACE TABLE pages AS SELECT * FROM read_csv(?, header=false, auto_detect=false, delim='\t', "
               "quote='', columns={'person_id':'INTEGER','page_id':'INTEGER','enwiki_title':'VARCHAR'})",
               [str(folder / 'pages.tsv')])
    if db.execute('SELECT count(*) != count(DISTINCT person_id) FROM pages').fetchone()[0]:
        raise ValueError('More than one English page per person')
    raw_count = json.loads((folder / 'edges.stats.json').read_text())['retainedRows']
    if raw_count:
        db.execute("CREATE OR REPLACE TABLE edges AS SELECT source_person_id, target_person_id "
                   "FROM read_csv(?, header=false, auto_detect=false, delim='\t', quote='', "
                   "columns={'source_person_id':'INTEGER','target_person_id':'INTEGER'}) GROUP BY ALL",
                   [str(folder / 'raw-edges.tsv')])
    else:
        db.execute('CREATE OR REPLACE TABLE edges (source_person_id INTEGER, target_person_id INTEGER)')
    log('Directed edges deduplicated; calculating coverage and degrees')
    for endpoint in ('source_person_id', 'target_person_id'):
        invalid = db.execute(f'SELECT count(*) FROM edges e ANTI JOIN pages p ON e.{endpoint}=p.person_id').fetchone()[0]
        if invalid:
            raise ValueError(f'{invalid} invalid {endpoint} endpoints')
    if db.execute('SELECT count(*) FROM edges WHERE source_person_id=target_person_id').fetchone()[0]:
        raise ValueError('Unexpected self-links after extraction')
    db.execute('''CREATE OR REPLACE TABLE nodes AS
        SELECT p.*, m.page_id, m.enwiki_title, m.person_id IS NOT NULL AS has_enwiki_page,
               coalesce(i.in_degree, 0)::BIGINT AS in_degree,
               coalesce(o.out_degree, 0)::BIGINT AS out_degree
        FROM people p LEFT JOIN pages m USING (person_id)
        LEFT JOIN (SELECT target_person_id AS person_id, count(*) AS in_degree FROM edges GROUP BY 1) i USING (person_id)
        LEFT JOIN (SELECT source_person_id AS person_id, count(*) AS out_degree FROM edges GROUP BY 1) o USING (person_id)''')
    edge_count = db.execute('SELECT count(*) FROM edges').fetchone()[0]
    counts = dict(zip(('total_people', 'mapped_people', 'people_with_edges', 'mapped_people_without_edges',
                       'people_without_matching_page', 'originally_listed_enwiki',
                       'mapped_but_not_originally_listed_enwiki', 'originally_enwiki_but_unmapped'),
                     db.execute('''SELECT count(*), count(*) FILTER (WHERE has_enwiki_page),
                        count(*) FILTER (WHERE in_degree+out_degree > 0),
                        count(*) FILTER (WHERE has_enwiki_page AND in_degree+out_degree=0),
                        count(*) FILTER (WHERE NOT has_enwiki_page),
                        count(*) FILTER (WHERE original_enwiki),
                        count(*) FILTER (WHERE has_enwiki_page AND NOT original_enwiki),
                        count(*) FILTER (WHERE NOT has_enwiki_page AND original_enwiki) FROM nodes''').fetchone()))
    sums = db.execute('SELECT sum(in_degree), sum(out_degree) FROM nodes').fetchone()
    if sums != (edge_count, edge_count):
        raise ValueError('Degree totals do not match the edge count')
    db.execute(f"COPY nodes TO {sql_string(folder / 'nodes.parquet.tmp')} (FORMAT PARQUET, COMPRESSION ZSTD)")
    db.execute(f'''COPY (SELECT e.source_person_id, e.target_person_id, s.qid AS source_qid,
                    t.qid AS target_qid, 'en' AS language, {sql_string(snapshot)} AS snapshot
                    FROM edges e JOIN people s ON s.person_id=e.source_person_id
                    JOIN people t ON t.person_id=e.target_person_id
                    ORDER BY e.source_person_id, e.target_person_id)
               TO {sql_string(folder / 'edges.parquet.tmp')} (FORMAT PARQUET, COMPRESSION ZSTD)''')
    preview = db.execute('''SELECT s.qid, s.name, t.qid, t.name FROM edges e
        JOIN nodes s ON s.person_id=e.source_person_id JOIN nodes t ON t.person_id=e.target_person_id
        WHERE s.qid IN ('Q937','Q517','Q7186','Q7259') ORDER BY s.qid, t.qid LIMIT 30''').fetchall()
    largest = db.execute('SELECT qid, name, in_degree, out_degree FROM nodes ORDER BY in_degree DESC LIMIT 10').fetchall()
    stages = {stage: json.loads((folder / f'{stage}.stats.json').read_text())
              for stage in ('props', 'pages', 'titles', 'targets', 'edges')}
    people_source = json.loads((folder / 'people-source.json').read_text()) if (folder / 'people-source.json').exists() else None
    if people_source:
        source_path = Path(people_source['path'])
        with source_path.open('rb') as source:
            people_source['sha256'] = hashlib.file_digest(source, 'sha256').hexdigest()
        labels_path = source_path.with_name('meta.json')
        if labels_path.exists():
            metadata = json.loads(labels_path.read_text(encoding='utf-8'))
            write_json(folder / 'node-labels.json', {key: metadata[key] for key in ('labels', 'regionParents') if key in metadata})
    report = {'status': 'complete', 'language': 'en', 'snapshot': snapshot, **counts,
              'directed_edges': edge_count, 'raw_person_links': raw_count,
              'duplicate_redirect_links_removed': raw_count - edge_count,
              'self_links_removed': stages['edges']['selfLinks'],
              'edge_definition': 'Unique directed English Wikipedia internal links between canonical main-namespace '
                                 'pages mapped to dataset QIDs, including template-generated links. Local target '
                                 'redirect chains are resolved. Self-links are excluded.',
              'coverage_note': 'An unmatched QID does not establish that a person lacks an English page. '
                               'Wikidata merges, deletions, or missing page properties can also prevent matching. '
                               'Snapshot is the dump release label, not an atomic timestamp for all tables.',
              'person_id_definition': 'people.sqlite rowid; joins the existing point-ids.bin.gz IDs',
              'extractor_sha256': extractor_hash, 'people_input': people_source,
              'inputs': {k: v[1] for k, v in files.items()},
              'stages': stages, 'example_edges': preview, 'highest_in_degree': largest,
              'validation': {'endpoints_are_mapped_dataset_people': True, 'no_self_links': True,
                             'unique_directed_pairs': True, 'degree_totals_equal_edge_count': True},
              'outputs': ['nodes.parquet', 'edges.parquet', 'graph.duckdb'] +
                         (['node-labels.json'] if (folder / 'node-labels.json').exists() else [])}
    db.execute('CHECKPOINT')
    db.close()
    for name in ('nodes.parquet', 'edges.parquet'):
        (folder / (name + '.tmp')).replace(folder / name)
    write_json(folder / 'graph.json', report)
    log(f'COMPLETE: {counts["total_people"]:,} people, {counts["mapped_people"]:,} mapped English pages, {edge_count:,} directed edges')


def extract(folder, snapshot, files, wait=False):
    project = ROOT / 'scripts/link_extractor/LinkExtractor.csproj'
    helper = project.parent / 'Program.cs'
    extractor_hash = hashlib.sha256(helper.read_bytes()).hexdigest()
    subprocess.run(['dotnet', 'build', str(project), '-c', 'Release', '--nologo', '-p:NuGetAudit=false'], check=True)
    dll = project.parent / 'bin/Release/net7.0/LinkExtractor.dll'
    dependencies = {'props': 'page_props', 'pages': 'page', 'titles': 'redirect',
                    'targets': 'linktarget', 'edges': 'pagelinks'}
    for stage, table in dependencies.items():
        receipt = folder / f'{stage}.done.json'
        stamp = {'extractor_sha256': extractor_hash, 'snapshot': snapshot}
        if receipt.exists() and json.loads(receipt.read_text()) == stamp:
            log(f'{stage}: resuming from completed checkpoint')
            continue
        name, info = files[table]
        verification = folder / (name + '.verified.json')
        while not verification.exists() or not (folder / name).exists():
            if not wait:
                raise FileNotFoundError(f'Input not yet downloaded and verified: {name}')
            log(f'{stage}: waiting for verified {table} dump')
            time.sleep(30)
        if json.loads(verification.read_text()) != info:
            raise ValueError(f'Dump verification receipt differs for {name}')
        log(f'Starting {stage}')
        subprocess.run(['dotnet', str(dll), stage, str(folder), snapshot], check=True)
        write_json(receipt, stamp)
        log(f'Finished {stage}: {(folder / (stage + ".stats.json")).read_text()}')
    export_graph(folder, snapshot, files, extractor_hash)


def main():
    global DOWNLOAD_BASE, DOWNLOAD_WORKERS
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--snapshot', required=True, help='YYYYMMDD English SQL dump date')
    parser.add_argument('--people', type=Path, default=ROOT / 'data/people.sqlite')
    parser.add_argument('--output', type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--download-only', action='store_true')
    mode.add_argument('--extract-only', action='store_true', help='Process existing downloads; wait for any still in progress')
    parser.add_argument('--sequential-downloads', action='store_true', help='One transfer per file instead of segmented ranges')
    parser.add_argument('--mirror', default=DOWNLOAD_BASE, help='Wikimedia dump mirror base URL, e.g. https://dumps.wikimedia.your.org')
    parser.add_argument('--connections', type=int, choices=(1, 2, 3), default=3, help='Maximum concurrent transfers (reduce after rate limiting)')
    args = parser.parse_args()
    if not args.mirror.startswith('https://'):
        parser.error('--mirror must use HTTPS')
    DOWNLOAD_BASE = args.mirror.rstrip('/')
    DOWNLOAD_WORKERS = args.connections
    if not re.fullmatch(r'\d{8}', args.snapshot):
        parser.error('--snapshot must be YYYYMMDD')
    if not args.download_only:
        if importlib.util.find_spec('duckdb') is None:
            parser.error('Install graph dependencies first: pip install -r scripts/requirements-graph.txt')
        if not shutil.which('dotnet'):
            parser.error('The .NET SDK is required for the streaming helper')
    folder = (args.output or ROOT / f'data/links/enwiki-{args.snapshot}').resolve()
    folder.mkdir(parents=True, exist_ok=True)
    files = get_manifest(folder, args.snapshot)
    prepare_people(folder, args.people)
    log(f'Pinned enwiki {args.snapshot}; compressed input size {sum(i[1]["size"] for i in files.values()) / 1e9:.2f} GB')
    if not args.extract_only:
        log(f'Download source: {DOWNLOAD_BASE}; checksums remain pinned to the original Wikimedia manifest')
    if not args.extract_only:
        if args.sequential_downloads:
            with ThreadPoolExecutor(max_workers=DOWNLOAD_WORKERS) as pool:
                tasks = [pool.submit(download_file, folder, *files[table]) for table in TABLES]
                for task in tasks:
                    task.result()
        else:
            for table in TABLES:
                download_segmented(folder, *files[table])
    if args.download_only:
        return
    extract(folder, args.snapshot, files, wait=args.extract_only)


if __name__ == '__main__':
    main()
