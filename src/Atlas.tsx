import { biography, binary, jsonData, countryData } from './staticData';
import { useEffect, useMemo, useRef, useState } from 'react';
import { neighbors, linkColors } from './neighbors';
import { contours } from 'd3-contour';
import { geoPath } from 'd3-geo';
import { Minus, Plus, RotateCcw, Search } from 'lucide-react';
import { HIDDEN, number, yearLabel } from './model';
import type { Metadata, Summary, ColorResolver } from './model';

export type Layout = "Hybrid" | "Hybrid · linked" | "Graph only";
type AtlasData = { xy:Float32Array; countries:Uint16Array; roles:Uint16Array; names:string[] };
type Hit = [number,string,number|null];
type View = {x:number;y:number;k:number};
type Props = {
  points:ArrayBuffer; summary:Summary; codes:Uint16Array; meta:Metadata;
  selected:number[]; other:number[]; colorFor:ColorResolver; opacity:number; dark:boolean;
  layout:Layout; changeLayout:(layout:Layout,mask?:Uint8Array)=>void;
  focus:number; close:()=>void; pick:(i:number)=>void; clear:()=>void; view:{current:View};
};
let cached:Promise<AtlasData>|undefined;
function load(n:number){
  return cached??=Promise.all([binary('atlas'),binary('roles'),jsonData<string[]>('role-labels'),countryData()])
    .then(([a,b,names,countries])=>{
      if(countries.byteLength!==2*n)throw Error();
      if(a.byteLength!==12*n||b.byteLength!==2*n) throw Error();
      return {countries:new Uint16Array(countries),xy:new Float32Array(a),roles:new Uint16Array(b),names};
    }).catch(e=>{cached=undefined;throw e;});
}

let graph:AtlasData|undefined;
async function graphLayout(base:AtlasData,n:number){
  if(graph)return graph;
  const coords=new Float32Array(await binary('graph-only'));
  if(coords.length!==n*2)throw Error();
  const xy=base.xy.slice();
  for(let i=0;i<n;i++){
    xy[3*i]=coords[2*i];
    xy[3*i+1]=coords[2*i+1];
  }
  return graph={...base,xy};
}

function blur(grid:Float32Array,w:number,h:number){
  const tmp=new Float32Array(grid.length);
  for(let pass=0;pass<5;pass++){
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=y*w+x;
      tmp[i]=(grid[i-1]+2*grid[i]+grid[i+1])/4;
    }
    for(let i=w;i<grid.length-w;i++)grid[i]=(tmp[i-w]+2*tmp[i]+tmp[i+w])/4;
  }
}
const shortRoles:Record<string,string>={militar:'Military',basket:'Basketball',athletic:'Athletics',sport:'Sports'};
function render(canvas:HTMLCanvasElement,p:Props,data:AtlasData,focus:number,links?:number[][]){
  const {xy,roles,names}=data;
  const {meta,codes,summary,other,selected,colorFor,dark,opacity}=p;
  const {k,x,y}=p.view.current;
  const w=canvas.clientWidth,h=canvas.clientHeight,d=Math.min(2,window.devicePixelRatio);
  canvas.width=Math.round(w*d);canvas.height=Math.round(h*d);
  const ctx=canvas.getContext('2d')!;
  const scale=Math.min(w,h)*.46*k, ox=w/2-x*scale,oy=h/2-y*scale;
  const pixels=ctx.createImageData(canvas.width,canvas.height);
  const rgb=new Uint32Array(pixels.data.buffer);
  const lookup=new Uint32Array(2048);
  for(let i=0;i<summary.totals.length;i++){

    const hex=parseInt(colorFor(other.includes(i)?-1:i).slice(1),16);
    const dim=selected.length&&!selected.includes(i);
    lookup[i]=((dim?24:220)<<24)|((hex&255)<<16)|(hex&65280)|(hex>>>16);
  }
  const step=6,gw=Math.ceil(w/step)+2,gh=Math.ceil(h/step)+2;
  const density=new Float32Array(gw*gh);
  const hit=new Int32Array(w*h).fill(-1);

  const cols=Math.ceil(w/145);
  const cells=new Map<number,{n:number;x:number;y:number;roles:Map<number,number>;countries:Map<number,number>}>();
  const radius=Math.round(d*(k<4?0:k<18?1:k<60?2:3));
  const stamp:number[]=[];
  for(let j=-radius;j<=radius;j++)for(let i=-radius;i<=radius;i++)
    if(i*i+j*j<=(radius+.35)**2)stamp.push(j*canvas.width+i);
  const last=summary.includeUndated?meta.rows:summary.last;
  let visible=0, labeled=0;
  const sampleLabels=k<2&&summary.totals.reduce((a,b)=>a+b,0)>500000;
  for(let i=summary.first;i<last;i++){
    if(codes[i]===HIDDEN)continue;
    const u=ox+scale*xy[3*i],v=oy+scale*xy[3*i+1];
    if(u<0||v<0||u>=w||v>=h)continue;
    visible++;
    const px=Math.floor(u*d),py=Math.floor(v*d);
    const color=lookup[codes[i]],offset=py*canvas.width+px;
    if((color>>>24)>=(rgb[offset]>>>24)){
      if(!radius)rgb[offset]=color;
      else if(px>=radius&&px<canvas.width-radius)for(const j of stamp)rgb[offset+j]=color;
      hit[Math.floor(v)*w+Math.floor(u)]=i;
    }
    if(focus>=0)continue;
    density[(1+Math.floor(v/step))*gw+1+Math.floor(u/step)]++;
    if((color>>>24)<100)continue;
    // Bound the cost of label histograms at overview scale.
    if(sampleLabels&&visible%5!==0)continue;
    labeled++;
    const key=Math.floor(v/88)*cols+Math.floor(u/145);
    let c=cells.get(key);
    if(!c){c={n:0,x:0,y:0,roles:new Map(),countries:new Map()};cells.set(key,c);}
    c.n++;c.x+=u;c.y+=v;
    const r=roles[i],country=data.countries[i];
    c.roles.set(r,(c.roles.get(r)||0)+1);
    c.countries.set(country,(c.countries.get(country)||0)+1);
  }
  ctx.putImageData(pixels,0,0);
  ctx.scale(d,d);
  if(focus<0&&visible>500){
    blur(density,gw,gh);
    const high=density.reduce((a,b)=>Math.max(a,b),0);
    const levels=[.009,.035,.10,.24,.5,.8].map(f=>high*f).filter(t=>t>.09);
    const path=geoPath(null,ctx);
    ctx.save();ctx.translate(-step,-step);ctx.scale(step,step);
    ctx.lineWidth=1/step;
    for(const shape of contours().size([gw,gh]).thresholds(levels)(Array.from(density))){
      ctx.beginPath();path(shape);
      ctx.fillStyle=dark?'#bbceff0a':'#4554ad09';ctx.fill();
      ctx.strokeStyle=dark?'#c6d7ff69':'#414e8460';ctx.stroke();
    }
    ctx.restore();
  }
  ctx.font='550 14px "Inter Variable", sans-serif';ctx.textAlign='center';
  ctx.lineWidth=4;ctx.lineJoin='round';ctx.strokeStyle=dark?'#121720':'white';
  ctx.fillStyle=dark?'#fff':'#172238';
  const used=new Set<string>(),boxes:number[][]=[];
  function top(m:Map<number,number>){return [...m].sort((a,b)=>b[1]-a[1])[0];}
  for(const c of [...cells.values()].sort((a,b)=>b.n-a.n)){
    if(c.n<Math.max(18,labeled*.009))break;
    const [r,rc]=top(c.roles),[country,cc]=top(c.countries);
    const name=names[r]||'';
    const role=shortRoles[name]||name.charAt(0).toUpperCase()+name.slice(1);
    const place=meta.labels.country[country];
    const label=[cc/c.n>.32&&country?place:'',rc/c.n>.18?role:''].filter(Boolean).join(' · ');
    if(!label||used.has(label))continue;
    const half=ctx.measureText(label).width/2+8;
    if(half*2>w)continue;
    const a=Math.min(w-half,Math.max(half,c.x/c.n)),b=Math.min(h-12,Math.max(18,c.y/c.n));
    if(b<55||boxes.some(([u,v,l])=>Math.abs(u-a)<half+l&&Math.abs(v-b)<34))continue;
    boxes.push([a,b,half]);used.add(label);
    ctx.strokeText(label,a,b);ctx.fillText(label,a,b);
  }
  if(focus>=summary.first&&focus<last&&codes[focus]!==HIDDEN){
    ctx.fillStyle=dark?'rgba(18,23,32,.88)':'rgba(255,255,255,.88)';
    ctx.fillRect(0,0,w,h);
    const fx=ox+scale*xy[3*focus],fy=oy+scale*xy[3*focus+1];
    const colors=linkColors(dark);
    for(const [direction,list] of (links??[]).entries()){
      ctx.strokeStyle=colors[direction];
      ctx.globalAlpha=list.length>250?.18:.55;
      ctx.lineWidth=list.length>250?.85:1.35;
      for(const id of list){
        ctx.beginPath();ctx.moveTo(fx,fy);
        ctx.lineTo(ox+scale*xy[3*id],oy+scale*xy[3*id+1]);ctx.stroke();
      }
    }
    ctx.globalAlpha=1;
    for(const [direction,list] of (links??[]).entries()){
      ctx.fillStyle=colors[direction];
      for(const id of list){
        const u=ox+scale*xy[3*id],v=oy+scale*xy[3*id+1];
        if(u<0||v<0||u>=w||v>=h)continue;
        hit[Math.floor(v)*w+Math.floor(u)]=id;
        ctx.beginPath();ctx.arc(u,v,list.length>250?2.3:3.6,0,Math.PI*2);ctx.fill();
      }
    }
    ctx.strokeStyle=dark?'#121720':'white';
    ctx.fillStyle=dark?'white':'#101827';
    ctx.beginPath();ctx.arc(fx,fy,5,0,Math.PI*2);ctx.fill();
    ctx.beginPath();ctx.arc(ox+scale*xy[3*focus],oy+scale*xy[3*focus+1],8,0,Math.PI*2);
    ctx.lineWidth=5;ctx.stroke();ctx.lineWidth=2;ctx.strokeStyle=dark?'white':'#101827';ctx.stroke();
  }
  canvas.style.opacity=String(opacity);
  return (u:number,v:number)=>{
    let best=81,index=-1;
    for(const list of links??[])for(const id of list){
      const dist=(u-ox-scale*xy[3*id])**2+(v-oy-scale*xy[3*id+1])**2;
      if(dist<best){best=dist;index=id;}
    }
    if(index>=0)return index;
    for(let j=Math.max(0,Math.floor(v)-9);j<Math.min(h,v+10);j++)
      for(let i=Math.max(0,Math.floor(u)-9);i<Math.min(w,u+10);i++){
        const id=hit[j*w+i];if(id<0)continue;
        const dist=(u-ox-scale*xy[3*id])**2+(v-oy-scale*xy[3*id+1])**2;
        if(dist<best){best=dist;index=id;}
      }
    return index;
  };
}

export function Atlas(p:Props){
  const canvas=useRef<HTMLCanvasElement>(null);
  const [base,setData]=useState<AtlasData>(),[error,setError]=useState(false);
  const [query,setQuery]=useState(''),[hits,setHits]=useState<Hit[]>();
  const [tip,setTip]=useState<{text:string;x:number;y:number}>();
  const {focus,summary,codes,layout}=p;
  const data=layout==='Graph only'?graph:base;
  const [loading,setLoading]=useState(false);
  const [failed,setFailed]=useState(false);
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  async function switchLayout(next:Layout){
    if(!base||next===layout||loading)return;
    setFailed(false);
    setLoading(true);
    try{
      const target=next==='Graph only'?await graphLayout(base,p.meta.rows):base;
      if(!mounted.current)return;
      const {focus,view,close,changeLayout}=latest.current;
      const mask=next!=='Hybrid'&&layout==='Hybrid'?new Uint8Array(p.meta.rows):undefined;
      if(mask)for(let i=0;i<mask.length;i++)mask[i]=Number(base.xy[i*3+2]>0);
      if(next!=='Hybrid'&&focus>=0&&!base.xy[3*focus+2])close();
      if((next==='Graph only')!==(layout==='Graph only')){
        view.current=focus>=0&&base.xy[3*focus+2]&&view.current.k>1
          ?{k:view.current.k,x:target.xy[3*focus],y:target.xy[3*focus+1]}
          :{k:1,x:0,y:0};
      }
      changeLayout(next,mask);
    }catch{setFailed(true);}
    finally{setLoading(false);}
  }
  const [network,setNetwork]=useState<{id:number;lists?:number[][]}>();
  useEffect(()=>{
    if(focus<0||!data)return;
    const controller=new AbortController();
    const degree=data.xy[3*focus+2];
    if(!degree){setNetwork({id:focus,lists:[[],[],[]]});return;}
    neighbors(focus,p.meta.rows,degree,controller.signal)
      .then(lists=>{if(!controller.signal.aborted)setNetwork({id:focus,lists});})
      .catch(()=>{if(!controller.signal.aborted)setNetwork({id:focus});});
    return ()=>controller.abort();
  },[focus,data,p.meta.rows]);
  const active=(i:number)=>i>=summary.first&&i<(summary.includeUndated?p.meta.rows:summary.last)&&codes[i]!==HIDDEN;
  const links=useMemo(()=>network?.id===focus?network.lists?.map(list=>list.filter(active)):undefined,
    [network,focus,summary,codes]);
  useEffect(()=>{
    if(focus<0)return;
    if(!active(focus)){p.close();return;}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!query)p.close();};
    window.addEventListener('keydown',escape);
    return ()=>window.removeEventListener('keydown',escape);
  },[focus,summary,codes,query]);
  const zoom=useRef((factor:number)=>{void factor;});
  const latest=useRef(p);latest.current=p;
  useEffect(()=>{load(p.meta.rows).then(setData).catch(()=>setError(true));},[p.meta]);
  const search=useRef<Worker|null>(null);
  const searchId=useRef(0);
  const [searchError,setSearchError]=useState(false);
  useEffect(()=>()=>{search.current?.terminate();search.current=null;},[]);
  useEffect(()=>{
    const id=++searchId.current;
    setHits(undefined);setSearchError(false);
    if(query.trim().length<2)return;
    const timer=setTimeout(()=>{
      const w=search.current??=new Worker(new URL('./search.worker.ts',import.meta.url),{type:'module'});
      w.onerror=()=>setSearchError(true);
      w.onmessage=({data})=>{
        if(data.id!==searchId.current)return;
        if(data.error){setSearchError(true);return;}
        const years=new Int16Array(p.points);
        setHits(data.hits.map(([i,name]:[number,string])=>[i,name,years[i*8]===-32768?null:years[i*8]]));
      };
      w.postMessage({id,url:new URL('./dataset/names.dat',document.baseURI).href,n:p.meta.rows,query:query.trim()});
    },250);
    return ()=>clearTimeout(timer);
  },[query,p.points,p.meta.rows]);
  const redraw=useRef(()=>{});
  useEffect(()=>{
    if(!data)return;
    const el=canvas.current!;
    const view=p.view;
    let drawn={...view.current},timer=0,hover=0,serial=0,drag:number[]|undefined;
    let nearest=(x:number,y:number)=>-1;
    function draw(){
      clearTimeout(timer);el.style.transform='';
      nearest=render(el,latest.current,data!,focus,links);drawn={...view.current};
    }
    redraw.current=draw;
    function hide(){clearTimeout(hover);serial++;setTip(undefined);}
    function preview(){
      hide();const v=view.current,s=Math.min(el.clientWidth,el.clientHeight)*.46*v.k;
      el.style.transform='translate('+(drawn.x-v.x)*s+'px,'+(drawn.y-v.y)*s+'px) scale('+v.k/drawn.k+')';
      clearTimeout(timer);timer=window.setTimeout(draw,90);
    }
    function change(f:number,u=0,v=0){
      const a=view.current;
      const k=Math.max(1,Math.min(2048,a.k*f));
      const delta=(1/a.k-1/k)/(Math.min(el.clientWidth,el.clientHeight)*.46);
      view.current=k===1?{x:0,y:0,k}:{x:a.x+u*delta,y:a.y+v*delta,k};preview();
    }
    zoom.current=change;
    function wheel(e:WheelEvent){
      e.preventDefault();const r=el.getBoundingClientRect();
      change(Math.exp(Math.max(-.65,Math.min(.65,-e.deltaY*.003))),e.clientX-r.left-r.width/2,e.clientY-r.top-r.height/2);
    }
    el.onpointerdown=e=>{hide();el.setPointerCapture(e.pointerId);drag=[e.clientX,e.clientY,view.current.x,view.current.y];};
    el.onpointermove=e=>{
      if(drag){
        const s=Math.min(el.clientWidth,el.clientHeight)*.46*view.current.k;
        view.current.x=drag[2]-(e.clientX-drag[0])/s;view.current.y=drag[3]-(e.clientY-drag[1])/s;
        preview();return;
      }
      hide();
      const u=e.offsetX,v=e.offsetY,id=nearest(u,v),ticket=serial;
      if(id<0)return;
      hover=window.setTimeout(async()=>{
        try{
          const person=await biography(id);
          if(serial!==ticket)return;
          const country=p.meta.labels.country[data.countries[id]];
          const degree=data.xy[id*3+2];
          setTip({x:Math.max(0,Math.min(el.clientWidth-265,u+10)),y:el.offsetTop+Math.max(0,v-76),
            text:[person.name,person.birth!==null?yearLabel(person.birth):'',country,person.role,degree?number(degree)+' links':'Metadata only'].filter(Boolean).join(' · ')});
        }catch{hide();}
      },110);
    };
    el.onpointerleave=hide;
    el.onpointercancel=()=>{drag=undefined;hide();};
    el.onpointerup=e=>{
      if(!drag)return;
      const moved=Math.hypot(e.clientX-drag[0],e.clientY-drag[1]);drag=undefined;
      if(moved>4){draw();return;}
      if(el.style.transform)draw();
      const r=el.getBoundingClientRect(),i=nearest(e.clientX-r.left,e.clientY-r.top);
      if(i<0){latest.current.clear();latest.current.close();}else latest.current.pick(i);
    };
    el.addEventListener('wheel',wheel,{passive:false});
    let width=el.clientWidth,height=el.clientHeight;
    const observer=new ResizeObserver(()=>{if(width!==el.clientWidth||height!==el.clientHeight){width=el.clientWidth;height=el.clientHeight;draw();}});observer.observe(el);
    return ()=>{observer.disconnect();clearTimeout(timer);clearTimeout(hover);serial++;el.removeEventListener('wheel',wheel);
      el.onpointerdown=el.onpointermove=el.onpointerup=el.onpointerleave=el.onpointercancel=null;};
  },[data,p.view,focus,links]);
  const selection=p.selected.join(',');
  useEffect(()=>{setTip(undefined);redraw.current();},[data,p.summary,p.colorFor,p.opacity,selection,focus,links]);
  if(!data)return <div className="map-loading">{error?'Embedding unavailable. Run the atlas preparation scripts.':'Loading atlas…'}</div>;
  return <div className="atlas">
    <canvas ref={canvas} aria-label="Biography embedding" />
    <div className="atlas-search"><label><Search size={16}/><input type="search" placeholder="Find a person" aria-label="Find a person" value={query}
      onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setQuery('');}}/></label>
      {query.trim().length>=2&&!hits&&<div><span>{searchError?'Search unavailable':'Searching…'}</span></div>}
      {hits&&<div>{!hits.length&&<span>No matches</span>}{hits.map(([id,name,birth])=>{
        const i=id,active=i>=p.summary.first&&i<(p.summary.includeUndated?p.meta.rows:p.summary.last)&&p.codes[i]!==HIDDEN;
        return <button key={id} disabled={!active} onClick={()=>{
          p.view.current={k:80,x:data.xy[3*i],y:data.xy[3*i+1]};setQuery('');p.pick(i);redraw.current();
        }}>{name}{birth!==null?' · '+yearLabel(birth):''}{!active?' (filtered)':''}</button>;
      })}</div>}
    </div>
    <div className="atlas-layout" role="group" aria-label="Atlas layout">
      {(['Hybrid','Hybrid · linked','Graph only'] as const).map(name=>
        <button key={name} aria-pressed={layout===name} disabled={loading}
          title={name==='Hybrid'?'Metadata and links, all people':name==='Hybrid · linked'?'Metadata and links, linked people only':'Wikipedia links alone, linked people only'}
          onClick={()=>switchLayout(name)}>{loading&&name==='Graph only'?'Loading…':name}</button>)}
    </div>
    {failed&&<div className="atlas-error" role="alert">Graph layout unavailable. Select Graph only to retry.</div>}
    <div className="atlas-tools">{([[2,Plus,'Zoom in'],[.5,Minus,'Zoom out'],[0,RotateCcw,'Reset atlas']] as const).map(([f,Icon,title])=>
      <button key={title} title={title} aria-label={title} onClick={()=>zoom.current(f)}><Icon size={17}/></button>)}</div>
    {focus>=0&&<div className="link-key" aria-live="polite">
      {links?links.some(l=>l.length)?links.map((list,i)=><span key={i}>
        <i style={{background:linkColors(p.dark)[i]}}/>{['Outgoing only','Incoming only','Mutual'][i]} {number(list.length)}</span>)
        :data.xy[3*focus+2]?'No links within filters':'No English graph links'
        :network?.id===focus?'Links unavailable':'Loading links…'}
      <button aria-label="Clear links" onClick={p.close}>×</button>
    </div>}
    {tip&&<div className="person-tooltip" style={{left:tip.x,top:tip.y}}>{tip.text}</div>}
  </div>;
}
