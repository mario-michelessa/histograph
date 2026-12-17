export {};
// Keep the two large strings off the UI thread. Offsets differ for some Unicode case mappings.
function offsets(names:string,n:number){
  const starts=new Uint32Array(n+1);
  let pos=0;
  for(let i=1;i<=n;i++){
    pos=names.indexOf('\n',pos)+1;
    if(!pos)throw Error('Truncated name index');
    starts[i]=pos;
  }
  return starts;
}
async function load(url:string,n:number){
  const response=await fetch(url);
  if(!response.ok||!response.body)throw Error('Name index unavailable');
  const names=await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).text();
  const lower=names.toLowerCase();
  return {names,lower,original:offsets(names,n),starts:offsets(lower,n)};
}
let index:ReturnType<typeof load>|undefined;
let latest=0;
self.onmessage=async({data})=>{
  const {url,n,query,id}=data;
  latest=id;
  try{
    const {names,lower,original,starts}=await (index??=load(url,n));
    if(latest!==id)return;
    const q=query.toLowerCase();
    const hits:[number,string][]=[];
    for(let pos=lower.indexOf(q);pos>=0;){
      let lo=0,hi=n;
      while(lo+1<hi){
        const mid=(lo+hi)>>>1;
        if(starts[mid]<=pos)lo=mid;else hi=mid;
      }
      const end=starts[lo+1];
      if(hits.length<12||end-starts[lo]-1<=hits[11][1].length){
        hits.push([lo,names.slice(original[lo],original[lo+1]-1)]);
        hits.sort((a,b)=>a[1].length-b[1].length||a[1].localeCompare(b[1]));
        if(hits.length>12)hits.pop();
      }
      pos=lower.indexOf(q,end);
    }
    self.postMessage({id,hits});
  }catch{
    index=undefined;
    self.postMessage({id,error:true});
  }
};
