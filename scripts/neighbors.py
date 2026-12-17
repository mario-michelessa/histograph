"""Build independently downloadable neighbor lists in timeline order."""
from embed import db, order, n, data, nodes, np, gzip, csr_matrix

dest = data/'neighbors'
dest.mkdir(exist_ok=True)
index = np.empty(n, np.int32)
index[order] = np.arange(n)
pairs = db.sql('select * from edges').fetchnumpy()
a = csr_matrix((np.ones(len(pairs['source_person_id']),np.uint8),
                (index[pairs['source_person_id']-1],index[pairs['target_person_id']-1])),shape=(n,n))
del pairs
# Direction bits: outgoing 1, incoming 2, both 3.
adj = a + 2*a.T
del a
adj.sort_indices()
assert np.all(np.diff(adj.indptr) + np.bincount(
    np.repeat(np.arange(n,dtype=np.int32),np.diff(adj.indptr))[adj.data==3],minlength=n)
    == nodes['degree'][order])
for i in range(0,n,2048):
    offsets = adj.indptr[i:i+2049]
    sl = slice(offsets[0], offsets[-1])
    ids = adj.indices[sl]
    # Keep counts per person and delta-code sorted neighbors with direction in low bits.
    delta = np.diff(ids,prepend=np.int32(0))
    starts = offsets[:-1][np.diff(offsets)>0]-offsets[0]
    delta[starts] = ids[starts]
    values = (delta<<2) | adj.data[sl]
    encoded = np.empty((len(values),4),np.uint8)
    for j in range(4):
        encoded[:,j] = (values&127) | ((values>=128).astype(np.uint8)<<7)
        values >>= 7
    keep = np.ones_like(encoded,dtype=bool)
    keep[:,1:] = encoded[:,:-1]>=128
    payload = np.diff(offsets).astype('<u4').tobytes()+encoded[keep].tobytes()
    (dest/f'{i//2048}.bin.gz').write_bytes(gzip.compress(payload,compresslevel=3,mtime=0))
sizes = [p.stat().st_size for p in dest.glob('*.bin.gz')]
print(len(sizes),sum(sizes),np.percentile(sizes,[50,95,100]),adj.nnz)
