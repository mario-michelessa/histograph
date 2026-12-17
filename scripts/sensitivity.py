"""Leave one input out across the graph and measure displacement on a fixed atlas."""
from embed import encode,folder,n,np,linked,json
from project import interpolate,fit,threadpool_limits

x = np.load(folder/'embedding.npy',mmap_mode='r')
ids = np.random.default_rng(100).choice(n,20000,replace=False)
landmarks = x[np.random.default_rng(301).choice(n,16000,replace=False)]
with threadpool_limits(5):
    xy = np.load(folder/'landmarks.npy') if (folder/'landmarks.npy').exists() else fit(landmarks)
    def project(features):
        return interpolate(features,landmarks,xy,np.zeros((len(ids),2)))
    base = project(x[ids])
    actual = np.load(folder/'projection.npy')[ids]
    error = np.linalg.norm(base-actual,axis=1)
    print('Unjittered baseline vs saved positions',np.percentile(error,[50,95]))
    assert np.median(error)<.01
    results = {}
    for key in ('links','role','occupation','country','birth','region'):
        sample = encode(key)[ids]
        shifts = np.linalg.norm(project(sample)-base,axis=1)
        results[key] = {group:float(np.mean(shifts[mask])) for group,mask in
            [('all',np.ones(len(ids),bool)),('linked',linked[ids]),('isolated',~linked[ids])]}
        print(key,results[key],flush=True)
        (folder/'sensitivity.json').write_text(json.dumps(results,indent=2))
