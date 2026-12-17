"""Graph-only Atlas. Person IDs index rows, only directed edges enter the model."""
from project import fit, interpolate, threadpool_limits
from pathlib import Path
import gzip
import duckdb
import numpy as np
from scipy.sparse import csr_matrix

data = Path(__file__).resolve().parents[1]/'data'
folder = data/'links/enwiki-20261201'

def normalize(x):
    x /= np.maximum(np.linalg.norm(x,axis=1,keepdims=True),1e-8)
    return x

def encode_links(n):
    with duckdb.connect(str(folder/'graph.duckdb'),read_only=True) as db:
        db.execute('set threads=4')
        edges = db.sql('select source_person_id,target_person_id from edges').fetchnumpy()
    a = csr_matrix((np.ones(len(edges['source_person_id']),np.float32),
                    (edges['source_person_id']-1,edges['target_person_id']-1)),shape=(n,n))
    del edges
    degree = np.diff(a.indptr) + np.bincount(a.indices,minlength=n)
    linked = np.flatnonzero(degree)
    a = a[linked][:,linked].tocsr()
    w = (1+degree[linked]).astype(np.float32)**(-.12)
    a.data *= w[a.indices]
    a.data *= np.repeat(w,np.diff(a.indptr))
    print('Linked nodes',len(linked),'edges',a.nnz,flush=True)
    # Multi-scale graph diffusion. Retain local structure with a smaller
    # early contribution, then emphasize wider neighborhoods.
    z = normalize(np.random.default_rng(42).standard_normal((len(linked),64),dtype=np.float32))
    result = np.zeros_like(z)
    for hop in range(1,17):
        out = a @ z
        out += .7*(a.T @ z)
        z = normalize(normalize(out)+.25*z)
        if hop in (2, 6, 10, 16):
            result += {2:.15,6:.4,10:.8,16:1.}[hop]*z
        print('Completed hop',hop,flush=True)
    return linked,normalize(result)

if __name__=='__main__':
    with gzip.open(data/'point-ids.bin.gz') as source:
        order = np.frombuffer(source.read(),'<u4')-1
    n = len(order)
    assert np.array_equal(np.sort(order),np.arange(n))
    linked,x = encode_links(n)
    np.save(folder/'graph-only-ids.npy',linked+1)
    np.save(folder/'graph-only-embedding.npy',x)
    rng = np.random.default_rng(301)
    landmarks = x[rng.choice(len(x),16000,replace=False)]
    with threadpool_limits(5):
        xy = fit(landmarks)
        print('Projecting graph',flush=True)
        result = interpolate(x,landmarks,xy,rng)
    assert np.isfinite(result).all()
    # Excluded rows are removed by the UI before rendering.
    packed = np.zeros((n,2),dtype='<f4')
    packed[linked] = result
    np.save(folder/'graph-only-projection.npy',result)
    with gzip.open(data/'graph-only.bin.gz.tmp','wb',compresslevel=2) as out:
        out.write(packed[order].tobytes())
    (data/'graph-only.bin.gz.tmp').replace(data/'graph-only.bin.gz')
    print('Graph-only projection',result.shape,result.min(0),result.max(0))
