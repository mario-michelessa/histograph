"""Landmark t-SNE and local interpolation for the full population."""
import numpy as np
from sklearn.manifold import TSNE
from threadpoolctl import threadpool_limits
from scipy.spatial import cKDTree

def interpolate(x, landmarks, xy, noise):
    radius = cKDTree(xy).query(xy,k=9)[0][:,-1].clip(.006,.055)
    # Use coarse partitions to bound the cost of local interpolation.
    pivots = landmarks[:256]
    candidates = np.argpartition(-(pivots @ landmarks.T),511,axis=1)[:,:512]
    result = np.empty((len(x),2),np.float32)
    for start in range(0,len(x),200000):
        part = x[start:start+200000]
        buckets = (part @ pivots.T).argmax(1)
        for b in np.unique(buckets):
            ids = np.flatnonzero(buckets==b)
            subset = candidates[b]
            scores = part[ids] @ landmarks[subset].T
            near = np.argpartition(-scores,7,axis=1)[:,:8]
            best = np.argmax(scores,axis=1)
            center = xy[subset[best]]
            scale = radius[subset[best],None]
            delta = xy[subset[near]]-center[:,None]
            weights = np.exp(12*(np.take_along_axis(scores,near,axis=1)-1)
                             -np.sum(delta**2,axis=2)/(5*scale**2))
            smooth = (weights[:,:,None]*delta).sum(1)/weights.sum(1,keepdims=True)
            result[start+ids] = center+smooth+(noise.normal(size=center.shape) if isinstance(noise,np.random.Generator) else noise[start+ids])*scale*.34
    return result


def fit(landmarks):
    xy = TSNE(perplexity=48, random_state=42, max_iter=850,verbose=1).fit_transform(landmarks)
    xy -= xy.mean(0)
    xy /= np.max(np.abs(xy))
    return xy


if __name__ == '__main__':
    from embed import data, folder, order, linked, n, gzip, nodes
    rng = np.random.default_rng(301)
    x = np.load(folder/'embedding.npy',mmap_mode='r')
    landmarks = x[rng.choice(n,16000,replace=False)]
    with threadpool_limits(5):
        xy = fit(landmarks)
        np.save(folder/'landmarks.npy',xy)
        result = interpolate(x,landmarks,xy,rng)
    assert np.isfinite(result).all()
    np.save(folder/'projection.npy',result)
    # 2 float coordinates and total directed degree in timeline order.
    packed = np.column_stack((result, nodes['degree'])).astype('<f4')
    with gzip.open(data/'atlas.bin.gz.tmp','wb',compresslevel=2) as out:
        out.write(packed[order].tobytes())
    (data/'atlas.bin.gz.tmp').replace(data/'atlas.bin.gz')
    print('Projected', n, linked.sum(),result.min(0),result.max(0))
