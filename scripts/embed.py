"""Encode Histograph people using features and two rounds of link propagation."""
from pathlib import Path
import gzip
import sqlite3
import hashlib
import json
import duckdb
import numpy as np
from scipy.sparse import csr_matrix

data = Path(__file__).resolve().parents[1] / 'data'
folder = data / 'links/enwiki-20261201'
report = json.loads((folder/'graph.json').read_text(encoding='utf8'))
with (data/'people.sqlite').open('rb') as f:
    if hashlib.file_digest(f,'sha256').hexdigest() != report['people_input']['sha256']:
        raise ValueError('Rebuild the graph for the current people.sqlite before encoding.')
dim = 64
db = duckdb.connect(str(folder/'graph.duckdb'), read_only=True)
db.execute('set threads=4')
nodes = db.sql('select person_id, country, occupation, region, coalesce(birth,-32768) as year_num, in_degree+out_degree as degree from nodes order by person_id').fetchnumpy()
n = len(nodes['degree'])
assert np.array_equal(nodes['person_id'], np.arange(1,n+1))
with gzip.open(data/'point-ids.bin.gz') as f:
    order = np.frombuffer(f.read(), '<u4') - 1
assert np.array_equal(np.sort(order), np.arange(n))
linked = nodes['degree'] > 0

def normalize(x):
    x /= np.maximum(np.linalg.norm(x,axis=1,keepdims=True), 1e-8)
    return x

def encode(omit=None):
    rng = np.random.default_rng(42)
    with sqlite3.connect((data/'people.sqlite').as_uri()+'?mode=ro',uri=True) as people:
        roles = {}
        role = np.fromiter((roles.setdefault(r,len(roles)) for r, in people.execute('select role from people order by rowid')),np.int32)
    print('Encoding features',n,len(roles),flush=True)
    x = np.zeros((n,dim),np.float32)
    for key, (ids, weight) in zip(("country","region","occupation","role"), [(nodes['country'],.78),(nodes['region'],.33),(nodes['occupation'],.85),(role,1.)]):
        code = rng.standard_normal((int(ids.max())+1,dim),dtype=np.float32)
        if key != omit:
            x += code[ids]*weight
    year = nodes['year_num']
    # Smooth time features with a wider bandwidth for ancient births.
    t = np.arcsinh((year.astype(float)-1950)/125)*5
    freq = rng.normal(size=dim)
    phase = rng.uniform(0,2*np.pi,dim)
    for start in range(0,n,50000):
        s = slice(start,start+50000)
        if omit != "birth":
            x[s] += np.cos(t[s,None]*freq+phase)*(year[s,None]!=-32768)
    normalize(x)
    if omit == 'links':
        return x
    print('Building directed adjacency',flush=True)
    pairs = db.sql('select * from edges').fetchnumpy()
    a = csr_matrix((np.ones(len(pairs['source_person_id']),np.float32),
        (pairs['source_person_id']-1,pairs['target_person_id']-1)),shape=(n,n))
    del pairs
    # Reduce the contribution of hubs. Use both directions with more weight on outgoing links.
    w = (1+nodes['degree']).astype(np.float32)**(-.35)
    a.data *= w[a.indices]
    a.data *= np.repeat(w,np.diff(a.indptr))
    def diffuse(z):
        out = a @ z
        out += .7*(a.T @ z)
        return normalize(out)
    print('Propagating',flush=True)
    seed = normalize(rng.standard_normal(x.shape,dtype=np.float32))
    seed *= 2
    seed += x
    first = diffuse(seed)
    del seed
    second = diffuse(first)
    if omit != "one_hop":
        x += first*.8
    if omit != "two_hop":
        x += second*1.15
    normalize(x)
    assert np.isfinite(x).all()
    return x

if __name__ == '__main__':
    np.save(folder/'embedding.npy', encode())
