"""Generate GitHub Pages assets from the prepared, timeline-ordered data."""
from pathlib import Path
import array
import gzip
import json
import re
import shutil
import sqlite3
import sys
import hashlib

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT/'data'
OUT = ROOT/'.site-data'
PACK = 40
BLOCK = 2048

def emit(name, raw):
    path = OUT/name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))

def prepare():
    assert sys.byteorder == 'little'
    OUT.mkdir(exist_ok=True)
    (OUT/'.nojekyll').touch()
    meta = json.loads((DATA/'meta.json').read_text())
    n = meta['rows']
    raw = gzip.decompress((DATA/'points.bin.gz').read_bytes())
    assert len(raw)==16*n
    for facet,offset,width in [('continent',13,1),('occupation',3,1),('region',2,1),('country',8,2),
                               ('polity',10,2),('gender',12,1),('edition',4,4),('reach',14,2)]:
        field = bytearray(n*width)
        for j in range(width):
            field[j::width]=raw[offset+j::16]
        emit(f'dataset/{facet}.dat',field)
    emit('dataset/meta.dat',(DATA/'meta.json').read_bytes())
    order = array.array('I',gzip.decompress((DATA/'point-ids.bin.gz').read_bytes()))
    assert len(order)==n
    years = memoryview(raw).cast('h')
    # Only read the graph page map at build time. Numeric page IDs give stable URLs.
    english = array.array('I',[0])*(n+1)
    graph = DATA/'links/enwiki-20261201'
    if (graph/'pages.tsv').exists():
        with (DATA/'people.sqlite').open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest()!=json.loads((graph/'graph.json').read_text())['people_input']['sha256']:
                raise ValueError('Graph and person database differ')
        with (graph/'pages.tsv').open('rb') as rows:
            for line in rows:
                person,page,_=line.split(b'\t',2)
                english[int(person)] = int(page)
    print('Preparing biography blocks',flush=True)
    bios=[None]*(n+1)
    with sqlite3.connect((DATA/'people.sqlite').as_uri()+'?mode=ro',uri=True) as db:
        for i,name,qid,birth,death,approx,role,count,wikis in db.execute(
                'select rowid,name,qid,birth,death,approximate,role,edition_count,wiki_editions from people order by rowid'):
            if not english[i]:
                editions=[v for v in wikis.split('|') if re.fullmatch('[a-z0-9_]+wiki',v) and v not in ('commonswiki','specieswiki')]
                site='enwiki' if 'enwiki' in editions else next(iter(editions),'')
            else:
                site=english[i]
            bios[i]=(name,qid,birth,death,approx,role,count,site)
    names=bytearray()
    for start in range(0,n,BLOCK):
        rows=[]
        for j in range(start,min(start+BLOCK,n)):
            row=bios[order[j]]
            assert (row[2] if row[2] is not None else -32768)==years[8*j]
            names.extend(row[0].replace('\n',' ').encode('utf8')+b'\n')
            rows.append(row)
        emit(f'dataset/bio/{start//BLOCK}.dat',json.dumps(rows,ensure_ascii=False,separators=(',',':')).encode())
    del bios
    emit('dataset/names.dat',names)
    for name in ('locations','atlas','roles','graph-only'):
        src=DATA/f'{name}.bin.gz'
        if src.exists():
            shutil.copyfile(src,OUT/f'dataset/{name}.dat')
    if (DATA/'roles.json').exists():
        emit('dataset/role-labels.dat',(DATA/'roles.json').read_bytes())
    if (DATA/'neighbors').exists():
        target=OUT/'dataset/neighbors'
        target.mkdir(exist_ok=True)
        for i in range((n+BLOCK-1)//BLOCK):
            shutil.copyfile(DATA/f'neighbors/{i}.bin.gz',target/f'{i}.dat')
    # Bundle independently gzipped records. Each offset table is only ~4.5 KB.
    for kind in ('bio','neighbors'):
        directory=OUT/'dataset'/kind
        if not directory.exists():
            continue
        total=(n+BLOCK-1)//BLOCK
        index=array.array('I')
        for start in range(0,total,PACK):
            with (directory/f'pack-{start//PACK}.dat').open('wb') as dest:
                index.append(0)
                for i in range(start,min(start+PACK,total)):
                    part=directory/f'{i}.dat'
                    dest.write(part.read_bytes())
                    index.append(dest.tell())
                    part.unlink()
        emit(f'dataset/{kind}/offsets.dat',index.tobytes())
    print('Static data ready',flush=True)

if __name__=='__main__':
    prepare()
