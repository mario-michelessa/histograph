import '@fontsource-variable/inter';
import '@radix-ui/themes/styles.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Popover, Select, SegmentedControl, Slider, Theme } from '@radix-ui/themes';
import { Info, Moon, PinOff, Sun } from 'lucide-react';
import type { Layout } from './Atlas';
import { lazy, Suspense } from 'react';
import { timeline, binary, biography, countryData } from './staticData';
import { Points } from './Points';
import { CATEGORY_DRAG_TYPE, ColorSwatch, OtherMenu, PaletteMenu } from './LegendMenus';
import { makeHistogram } from './histogram';
import type { Histogram } from './histogram';
const MapView=lazy(()=>import('./MapView').then(m=>({default:m.MapView})));
const Atlas=lazy(()=>import('./Atlas').then(m=>({default:m.Atlas})));
import type { MapViewport } from './MapView';
import { FACETS, PALETTES, categoryColor, otherColor, compact, number, rangeLabel, termLabel, yearLabel } from './model';
import type { Clause, ColorResolver, Facet, Metadata, Mode, Palette, Range, Summary, Term } from './model';

type Person = { name:string; birth:number|null; death:number|null; approximate:boolean; role:string; qid:string; edition_count:number };
type Drag = { x:number; y:number; currentX:number; currentY:number; shift:boolean };
const isUnknown = (label:string) => label.toLowerCase().includes('unknown') || label === 'No edition listed';
function ticks([start,end]:Range) {
 const span=end-start; const rough=Math.max(1,span/7); const power=10**Math.floor(Math.log10(rough));
 const step=[1,2,5,10].map(n=>n*power).find(n=>n>=rough) ?? power*10;
 const values:number[]=[]; for(let y=Math.ceil(start/step)*step;y<=end;y+=step) values.push(y);
 return values;
}
function DataSource() {
  return <Popover.Root>
    <Popover.Trigger>
      <Button variant="ghost" color="gray" aria-label="About the data" title="About the data">
        <Info size={18} />
      </Button>
    </Popover.Trigger>
    <Popover.Content className="data-source-popover" size="1" align="end" aria-label="About the data">
      <strong>Data source</strong>
      <p><cite>Cross-Verified Database of Notable People</cite>, Laouenan et al. (2022). The authors compiled 2.29 million biographies from seven Wikipedia editions and Wikidata.</p>
      <p>Sciences Po Dataverse v2.2 · CC BY-SA 4.0<br />Map outlines from Natural Earth via World Atlas.</p>
      <p>Hybrid combines birth year, citizenship, region and occupation with English Wikipedia links (December 2026, including templates). Hybrid · linked keeps those positions for people with links. Graph only places the same people using only the structure of their links. Colors and labels still use metadata. Nearby points suggest similarity. The layout uses landmark t-SNE with slight jitter. Labels summarize local roles and countries.</p>
      <div className="data-source-links">
        <a href="https://doi.org/10.21410/7E4/RDAG3O" target="_blank" rel="noreferrer">Dataset</a>
        <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC9184645/" target="_blank" rel="noreferrer">Research paper</a>
      </div>
    </Popover.Content>
  </Popover.Root>;
}
function App(){
 const [meta,setMeta]=useState<Metadata>(); const [points,setPoints]=useState<ArrayBuffer>(); const [error,setError]=useState(''); const [dark,setDark]=useState(false); const [opacity,setOpacity]=useState(1); const [palette,setPalette]=useState<Palette>('Atlas');
 function toggleTheme(){if(document.startViewTransition&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches)document.startViewTransition(()=>flushSync(()=>setDark(value=>!value)));else setDark(value=>!value);}
 useEffect(()=>{timeline().then(({meta,points})=>{setMeta(meta);setPoints(points);}).catch(()=>setError('Could not load the dataset.'));},[]);
 return <Theme accentColor="indigo" grayColor="slate" radius="medium" appearance={dark?'dark':'light'}><header className="app-header"><strong>Histograph</strong><div className="header-controls"><label>Opacity <input type="range" style={{"--range-progress":`${(opacity*100-5)/95*100}%`} as React.CSSProperties} min={5} max={100} value={Math.round(opacity*100)} onChange={event=>setOpacity(Number(event.target.value)/100)} aria-label="Graph opacity"/><span>{Math.round(opacity*100)}%</span></label><PaletteMenu palette={palette} dark={dark} onChange={setPalette}/><Button variant="ghost" color="gray" aria-label={dark?'Switch to light mode':'Switch to dark mode'} onClick={toggleTheme}>{dark?<Sun size={18}/>:<Moon size={18}/>}</Button><DataSource /></div></header>{meta&&points?<Explorer meta={meta} points={points} dark={dark} opacity={opacity} palette={palette}/>:<div className="loading">{error||'Loading…'}</div>}</Theme>;
}
function Explorer({meta,points,dark,opacity,palette}:{meta:Metadata;points:ArrayBuffer;dark:boolean;opacity:number;palette:Palette}){
 const [grouping,setGrouping]=useState<Facet>('continent'); const [mode,setMode]=useState<Mode>(location.hash==='#atlas'?'atlas':'points'); const [range,setRange]=useState<Range>([meta.minYear,meta.maxYear]);
 const [clauses,setClauses]=useState<Clause[]>([]); const [chosen,setChosen]=useState<Term[]>([]); const [overrides,setOverrides]=useState<Partial<Record<Facet,Record<number,string>>>>({}); const [restored,setRestored]=useState<Partial<Record<Facet,number[]>>>({}); const [hover,setHover]=useState<{person:Person;x:number;y:number}|null>(null);
 const [trajectory,setTrajectory]=useState(false); const [locations,setLocations]=useState<Float32Array>(); const [person,setPerson]=useState<Person|null>(null); const [wiki,setWiki]=useState<string|null>(null);
 const [result,setResult]=useState<Summary>(); const [codes,setCodes]=useState<Uint16Array>(); const [busy,setBusy]=useState(true); const [error,setError]=useState(''); const [drag,setDrag]=useState<Drag|null>(null);
 const [layout,setLayout]=useState<Layout>('Hybrid');
 const linkedOnly=mode==='atlas'&&layout!=='Hybrid';
 function changeLayout(next:Layout,mask?:Uint8Array){
   if(mask)worker.current?.postMessage({type:'linked',mask},[mask.buffer]);
   setLayout(next);
 }
 const fields=useRef(new Map<string,Promise<ArrayBuffer>>());
 const [atlasFocus,setAtlasFocus]=useState(-1); const atlasView=useRef({x:0,y:0,k:1}); const mapView=useRef<MapViewport>({scale:1,x:0,y:0}); const mapDelay=useRef(0); const mapProgress=useRef(0); const mapTool=useRef<'pan'|'select'>('pan'); const [selectionVersion,setSelectionVersion]=useState(0); const [trajectoryCount,setTrajectoryCount]=useState<number|null>(null); const wikiSeq=useRef(0); const worker=useRef<Worker | undefined>(undefined); const seq=useRef(0); const cache=useRef(new Map<string,Uint16Array>()); const anchor=useRef<number|null>(null); const hoverTimer=useRef<number | undefined>(undefined); const hoverSeq=useRef(0); const skipClick=useRef(false); const pointer=useRef<Drag|null>(null);
 useEffect(()=>{const w=new Worker(new URL('./summary.worker.ts',import.meta.url),{type:'module'});worker.current=w;w.postMessage({type:'init',meta,points});w.onmessage=({data}:{data:Summary})=>{if(data.codes){cache.current.clear();cache.current.set(data.key,data.codes);}if(data.id!==seq.current)return;setCodes(data.codes||cache.current.get(data.key));setResult(data);setBusy(false);};w.onerror=()=>setError('Could not calculate the timeline.');return()=>w.terminate();},[meta,points]);
 useEffect(()=>{if(mode==='map'&&!locations)binary('locations').then(b=>{if(b.byteLength!==meta.rows*16)throw Error();setLocations(new Float32Array(b));}).catch(()=>setError('Could not load locations.'));},[mode,locations,meta.rows]);
 useEffect(()=>{
   const id=++seq.current;
   setBusy(true);
   const required=new Set([grouping,...clauses.flat().map(t=>t.facet)]);
   async function ensureField(name:string){
     if(name==='continent')return;
     let pending=fields.current.get(name);
     if(!pending){
       pending=(name==='country'?countryData():binary(name)).then(buffer=>{
         const width=name==='edition'?4:['country','polity','reach'].includes(name)?2:1;
         if(buffer.byteLength!==width*meta.rows)throw Error();
         worker.current?.postMessage({type:'field',name,buffer});
         return buffer;
       }).catch(e=>{fields.current.delete(name);throw e;});
       fields.current.set(name,pending);
     }
     await pending;
   }
   Promise.all([...required].map(ensureField)).then(()=>{
     if(id===seq.current)worker.current?.postMessage({type:'summary',request:{id,grouping,clauses,range,selectionVersion,linkedOnly}});
   }).catch(()=>{if(id===seq.current){setBusy(false);setError('Could not load this grouping. Reload to retry.');}});
 },[grouping,clauses,range,selectionVersion,linkedOnly,meta]);
 const current=result?.key===JSON.stringify([grouping,clauses,selectionVersion,linkedOnly]);
 const order=useMemo(()=>result&&current?Array.from(result.totals.keys()).filter(i=>result.totals[i]>0).sort((a,b)=>result.totals[b]-result.totals[a]):[],[result,current]);
 const pinned = restored[grouping];
 const { display, other } = useMemo(() => {
   if (order.length <= 11) return { display: order, other: [] };
   const priority = (pinned ?? []).filter(id => order.includes(id));
   const visible = [...priority, ...order.filter(id => !priority.includes(id))].slice(0, 11);
   return { display: [...visible, -1], other: order.filter(id => !visible.includes(id)) };
 }, [order, pinned]);
 const customColors = overrides[grouping];
 const colorSlots = useMemo(() => {
   const slots = new Map<number, number>();
   const used = new Set<number>();
   const size = PALETTES[palette].length;
   for (const id of display) {
     if (id === -1 || isUnknown(meta.labels[grouping][id])) continue;
     let slot = id % size;
     while (used.has(slot)) slot = (slot + 1) % size;
     slots.set(id, slot);
     used.add(slot);
   }
   return slots;
 }, [display, grouping, meta, palette]);
 const colorFor: ColorResolver = useMemo(() => id => customColors?.[id] ?? (
   id === -1 ? otherColor(dark) : categoryColor(colorSlots.get(id) ?? id, isUnknown(meta.labels[grouping][id]), dark, palette)
 ), [customColors, dark, meta, grouping, palette, colorSlots]);
 const histogram = useMemo(() => result && current && (mode === 'count' || mode === 'share')
   ? makeHistogram(result, range, display, other, mode === 'count') : undefined,
 [result, current, range, display, other, mode]);
 const total = result?.totals.reduce((sum, count) => sum + count, 0) ?? 0;

 function restoreCategory(id: number) {
   anchor.current = null;
   setRestored(previous => ({
     ...previous, [grouping]: [id, ...(previous[grouping] ?? []).filter(value => value !== id)].slice(0, 11),
   }));
 }

 function changeColor(id: number, color?: string) {
   setOverrides(previous => {
     const next = { ...previous[grouping] };
     if (color) next[id] = color;
     else delete next[id];
     return { ...previous, [grouping]: next };
   });
 }
 function applyTrajectories(indices:Uint32Array|null){worker.current?.postMessage({type:'selection',indices});setTrajectoryCount(indices===null?null:indices.length);setSelectionVersion(v=>v+1);setChosen([]);}
 function groupIds(id:number){return id===-1?other:[id];}
 function select(idsToSelect:number[],add:boolean,toggle=false){const terms=idsToSelect.map(id=>({facet:grouping,id}));setChosen(prev=>{if(!add&&toggle&&prev.length===terms.length&&terms.every(n=>prev.some(t=>t.facet===n.facet&&t.id===n.id)))return [];return add?[...prev.filter(t=>!terms.some(n=>n.facet===t.facet&&n.id===t.id)),...terms]:terms;});}
 function labelClick(index:number,shift:boolean){if(skipClick.current){skipClick.current=false;return;}if(shift&&anchor.current!==null){const lo=Math.min(anchor.current,index),hi=Math.max(anchor.current,index);select(display.slice(lo,hi+1).flatMap(groupIds),true);}else{select(groupIds(display[index]),shift,true);anchor.current=index;}}
 function clearSelection() {
   setChosen([]);
   anchor.current = null;
   skipClick.current = false;
 }
 function isolate(exclude:boolean){setClauses(prev=>[...prev,chosen.map(t=>({...t,exclude}))]);setChosen([]);}
 function position(event:React.PointerEvent<HTMLDivElement>){const r=event.currentTarget.getBoundingClientRect();return {x:Math.max(0,Math.min(r.width,event.clientX-r.left)),y:Math.max(0,Math.min(r.height,event.clientY-r.top)),width:r.width,height:r.height};}
 function lane(y:number,height:number){return Math.min(display.length-1,Math.max(0,Math.floor(y/height*display.length)));}
 function barGroup(x: number, y: number, width: number, height: number) {
   const bin = histogram?.bins.find(item => x / width >= item.left && x / width < item.right);
   const fraction = 1 - y / height;
   return bin?.segments.find(segment => fraction >= segment.bottom && fraction <= segment.top)?.id ?? -2;
 }
 function nearest(x:number,y:number,width:number,height:number){if(!result||!codes||mode!=='points')return -1;const data=new Uint32Array(points);const others=new Set(other);let first=result.first,last=result.last;
  if(x<width*.94){const span=range[1]-range[0]+1;const margin=Math.ceil(span*12/(width*.94))+2;const yr=range[0]+x/(width*.94)*span;const from=Math.max(range[0],Math.floor(yr-margin));const to=Math.min(range[1],Math.ceil(yr+margin));first=meta.yearOffsets[from-meta.minYear];last=meta.yearOffsets[to-meta.minYear+1];}else if(result.includeUndated){first=meta.dated;last=meta.rows;}else return -1;
  let best=-1,distance=9;for(let i=first;i<last;i++){const group=codes[i];if(group===65535)continue;const row=display.indexOf(others.has(group)?-1:group);if(row<0)continue;let seed=(i+1)>>>0;seed=Math.imul(seed^(seed>>>16),0x45d9f3b);seed=Math.imul(seed^(seed>>>16),0x45d9f3b);seed=(seed^(seed>>>16))>>>0;const yr=(data[i*4]<<16)>>16;const px=yr===-32768?.975:.94*(yr-range[0]+.1+.8*(seed&65535)/65535)/(range[1]-range[0]+1);const py=(row+.08+.84*(seed>>>16)/65535)/display.length;const d=Math.hypot(px*width-x,py*height-y);if(d<distance){distance=d;best=i;}}return best;
 }
 function loadPerson(index:number,done:(p:Person)=>void){
   if(index>=0)biography(index).then(done).catch(()=>setError('Could not load the person.'));
 }
 function closePerson(){wikiSeq.current++;setPerson(null);setAtlasFocus(-1);}
 function showPerson(index:number){
   setAtlasFocus(mode==='atlas'?index:-1);
   const request=++wikiSeq.current;
   setPerson(null);setWiki(null);
   biography(index).then(individual=>{
     if(request!==wikiSeq.current)return;
     setPerson(individual);setWiki(individual.wiki);
   }).catch(()=>{if(request===wikiSeq.current)setError('Could not load the person.');});
 }
 const isFull=range[0]===meta.minYear&&range[1]===meta.maxYear;
 return <main onClick={event => {
   if (event.target instanceof Element && (
     event.target === event.currentTarget ||
     event.target.matches('.explorer, .plot, .category-list, .axis, .dated-axis, .count-axis')
   )) clearSelection();
 }}>
  <div className="datebar"><span>{rangeLabel(range)}</span><div className="date-slider"><Slider value={range} min={meta.minYear} max={meta.maxYear} onValueChange={v=>setRange([v[0],v[1]])} aria-label="Birth years"/><div className="era-markers" aria-label="Historical period markers">{[{year:-3000,label:'Antiquity'}, {year:500,label:'Middle Ages'}, {year:1800,label:'Modern'}].map((era,i)=><span className={`era-marker era-${i}`} key={era.label} style={{left:`${(era.year-meta.minYear)/(meta.maxYear-meta.minYear)*100}%`}} title={`${era.label} · ${yearLabel(era.year)} · approximate European chronology`}><i/><span>{era.label}</span></span>)}</div></div><Button variant="ghost" onClick={()=>setRange([meta.minYear,meta.maxYear])}>All years</Button></div>
  <div className="filterbar">{clauses.map((clause,index)=><div className="filter" key={index} title={clause.map(t=>termLabel(meta,t)).join(' or ')}><span>{clause[0]?.exclude?'Exclude ':''}{clause.map(t=>termLabel(meta,t)).join(' or ')}</span><button aria-label="Remove filter" onClick={()=>setClauses(old=>old.filter((_,i)=>i!==index))}>×</button></div>)}{trajectoryCount!==null&&<div className="filter"><span>{number(trajectoryCount)} trajectories</span><button aria-label="Remove trajectory selection" onClick={()=>applyTrajectories(null)}>×</button></div>}{(clauses.length>0||trajectoryCount!==null)&&<Button variant="ghost" size="1" onClick={()=>{setClauses([]);setChosen([]);if(trajectoryCount!==null)applyTrajectories(null);}}>Clear filters</Button>}</div>
  {error&&<div>{error}</div>}
  {result&&codes&&current&&<><div className="chart-controls"><div className="legend-controls"><Select.Root value={grouping} onValueChange={v=>{setGrouping(v as Facet);setChosen([]);anchor.current=null;}}><Select.Trigger aria-label="Group by"/><Select.Content className="grouping-menu" position="popper" align="start" sideOffset={6}>{Object.entries(FACETS).map(([key,label])=><Select.Item value={key} key={key}>{label}</Select.Item>)}</Select.Content></Select.Root><Button disabled={!chosen.length} onClick={()=>isolate(false)}>Isolate</Button><Button variant="soft" disabled={!chosen.length} onClick={()=>isolate(true)}>Exclude</Button><span className="total" aria-live="polite">{busy?'Updating…':`${number(total)} people`}</span></div><SegmentedControl.Root value={mode} onValueChange={v=>{if(mode==="atlas")closePerson();setMode(v as Mode);if(v==='atlas'||location.hash==='#atlas')history.replaceState(null,'',location.pathname+location.search+(v==='atlas'?'#atlas':''));setHover(null);}} aria-label="View"><SegmentedControl.Item value="count">Counts</SegmentedControl.Item><SegmentedControl.Item value="share">Shares</SegmentedControl.Item><SegmentedControl.Item value="points">Points</SegmentedControl.Item><SegmentedControl.Item value="map">Map</SegmentedControl.Item><SegmentedControl.Item value="atlas">Atlas</SegmentedControl.Item></SegmentedControl.Root></div>

  <div className="explorer"><div className="categories"><div className="category-list"
    onDragOver={event => {
      if (event.dataTransfer.types.includes(CATEGORY_DRAG_TYPE)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }
    }}
    onDrop={event => {
      const value = event.dataTransfer.getData(CATEGORY_DRAG_TYPE);
      if (value && other.includes(Number(value))) {
        event.preventDefault();
        restoreCategory(Number(value));
      }
    }}
    onPointerDown={e=>{const target=(e.target as Element).closest<HTMLElement>('[data-row]');if(!target||!e.currentTarget.contains(target)||(e.target as Element).closest('.legend-swatch,.expand,.legend-unpin'))return;const row=Number(target.dataset.row);pointer.current={x:e.clientX,y:row,currentX:e.clientX,currentY:row,shift:e.shiftKey};}} onPointerMove={e=>{if(!pointer.current)return;const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-row]') as HTMLElement|null;if(target)pointer.current.currentY=Number(target.dataset.row);}} onPointerUp={()=>{const d=pointer.current;pointer.current=null;if(!d||d.y===d.currentY)return;const lo=Math.min(d.y,d.currentY),hi=Math.max(d.y,d.currentY);select(display.slice(lo,hi+1).flatMap(groupIds),d.shift);anchor.current=d.y;skipClick.current=true;}}>
  {display.map((id, index) => {
    const isOther = id === -1;
    const name = isOther ? 'Other' : meta.labels[grouping][id];
    const count = isOther ? other.reduce((sum, value) => sum + result.totals[value], 0) : result.totals[id];
    const isSelected = groupIds(id).every(value => chosen.some(term => term.facet === grouping && term.id === value));
    return <div key={id} className={`legend-row ${isSelected ? 'selected' : ''}`} data-row={index}>
      <ColorSwatch name={name} color={colorFor(id)} resettable={customColors?.[id] !== undefined}
        onChange={color => changeColor(id, color)} onReset={() => changeColor(id)} />
      <button type="button" className="category" title={name} aria-pressed={isSelected}
        onClick={event => labelClick(index, event.shiftKey || event.ctrlKey || event.metaKey)}>
        <span>{name}</span><small>{compact(count)}</small>
      </button>
      {isOther && <OtherMenu groups={other.map(value => ({
        id: value, name: meta.labels[grouping][value], count: result.totals[value],
        selected: chosen.some(term => term.facet === grouping && term.id === value),
      }))} onSelect={(value, add) => select([value], add, true)} onRestore={restoreCategory} />}
      {!isOther && pinned?.includes(id) && <button type="button" className="legend-unpin icon-control"
        aria-label={`Unpin ${name}`} title={`Unpin ${name}`} onClick={() => {
          anchor.current = null;
          setRestored(previous => ({ ...previous, [grouping]: previous[grouping]?.filter(value => value !== id) }));
        }}><PinOff size={14} /></button>}
    </div>;
  })}
  </div></div>
  <div className={mode === 'count' ? 'plot count-plot' : 'plot'}><Suspense fallback={<div className="map-loading">Loading…</div>}>{mode==='atlas'?(<Atlas layout={layout} changeLayout={changeLayout} focus={atlasFocus} close={closePerson} view={atlasView} meta={meta} points={points} summary={result} codes={codes} selected={chosen.map(t=>t.id)} other={other} colorFor={colorFor} opacity={opacity} dark={dark} pick={showPerson} clear={clearSelection}/>):mode==='map'?(locations?<MapView dark={dark} opacity={opacity} trajectory={trajectory} onTrajectoryChange={setTrajectory} initialProgress={mapProgress.current} onProgressChange={v=>{mapProgress.current=v;}} initialDelay={mapDelay.current} onDelayChange={v=>{mapDelay.current=v;}} initialView={mapView.current} initialTool={mapTool.current} onViewChange={v=>{mapView.current=v;}} onToolChange={v=>{mapTool.current=v;}} locations={locations} points={points} range={range} onSelect={applyTrajectories} meta={meta} summary={result} codes={codes} order={display} other={other} colorFor={colorFor} selected={chosen.filter(t=>t.facet===grouping).map(t=>t.id)} onPick={showPerson} onEmptyClick={clearSelection}/>:<div className="map-loading">Loading map…</div>):<><div className="plot-area" onWheel={e=>{e.preventDefault();const r=e.currentTarget.getBoundingClientRect();const center=Math.max(0,Math.min(1,(e.clientX-r.left)/(.94*r.width)));const span=range[1]-range[0]+1;const next=Math.max(1,Math.min(meta.maxYear-meta.minYear+1,Math.round(span*(e.deltaY<0?.6:1.7))));const from=Math.max(meta.minYear,Math.min(meta.maxYear-next+1,Math.round(range[0]+center*span-center*next)));setRange([from,from+next-1]);}} onPointerDown={e=>{const p=position(e);const d={x:p.x,y:p.y,currentX:p.x,currentY:p.y,shift:e.shiftKey};pointer.current=d;setDrag(d);setHover(null);e.currentTarget.setPointerCapture(e.pointerId);}} onPointerMove={e=>{const p=position(e);if(pointer.current){const d={...pointer.current,currentX:p.x,currentY:p.y};pointer.current=d;setDrag(d);return;}if(mode!=='points')return;window.clearTimeout(hoverTimer.current);const x=p.x,y=p.y,w=p.width,h=p.height;const serial=++hoverSeq.current;hoverTimer.current=window.setTimeout(()=>{const index=nearest(x,y,w,h);if(index<0){setHover(null);return;}loadPerson(index,person=>{if(serial===hoverSeq.current)setHover({person,x,y});});},100);}} onPointerLeave={()=>{window.clearTimeout(hoverTimer.current);hoverSeq.current++;setHover(null);}} onPointerUp={e=>{const p=position(e),d=pointer.current;pointer.current=null;setDrag(null);if(!d)return;const dx=p.x-d.x,dy=p.y-d.y;if(Math.max(Math.abs(dx),Math.abs(dy))>8){if(Math.abs(dx)>Math.abs(dy)){const span=range[1]-range[0]+1;const lo=Math.floor(range[0]+Math.min(d.x,p.x)/(.94*p.width)*span);const hi=Math.floor(range[0]+Math.max(d.x,p.x)/(.94*p.width)*span);setRange([Math.max(range[0],Math.min(range[1],lo)),Math.max(range[0],Math.min(range[1],hi))]);}else{if(mode==='points'){const a=lane(d.y,p.height),b=lane(p.y,p.height);select(display.slice(Math.min(a,b),Math.max(a,b)+1).flatMap(groupIds),d.shift);}else{const ids=new Set<number>();for(let y=Math.min(d.y,p.y);y<=Math.max(d.y,p.y);y+=1){const group=barGroup(d.x,y,p.width,p.height);if(group!==-2)for(const id of groupIds(group))ids.add(id);}if(ids.size)select([...ids],d.shift);}}return;}if(mode==='points'){const i=nearest(p.x,p.y,p.width,p.height);if(i>=0){const group=codes[i];select(groupIds(other.includes(group)?-1:group),e.shiftKey||e.ctrlKey||e.metaKey,true);showPerson(i);}else clearSelection();}else{const id=barGroup(p.x,p.y,p.width,p.height);if(id===-2)clearSelection();else select(groupIds(id),e.shiftKey||e.ctrlKey||e.metaKey,true);}}}>
   {mode === 'points' ? <Points dark={dark} opacity={opacity} points={points} meta={meta} summary={result}
     codes={codes} range={range} order={display} other={other} colorFor={colorFor}
     selected={chosen.filter(term => term.facet === grouping).map(term => term.id)} />
     : histogram && <Bars dark={dark} opacity={opacity} histogram={histogram} logScale={mode === 'count'}
       colorFor={colorFor} selected={chosen.filter(term => term.facet === grouping).map(term => term.id)} other={other} />}

   {drag&&Math.max(Math.abs(drag.currentX-drag.x),Math.abs(drag.currentY-drag.y))>8&&<div className="brush" style={Math.abs(drag.currentX-drag.x)>Math.abs(drag.currentY-drag.y)?{left:Math.min(drag.x,drag.currentX),width:Math.abs(drag.currentX-drag.x),top:0,bottom:0}:{top:Math.min(drag.y,drag.currentY),height:Math.abs(drag.currentY-drag.y),left:0,right:0}}/>}
   {hover&&!drag&&<div className="person-tooltip" style={{left:Math.min(hover.x+12, Math.max(0,(document.querySelector('.plot-area')?.clientWidth??200)-200)),top:Math.max(0,hover.y-35)}}>{hover.person.name}{hover.person.birth!==null?` · ${yearLabel(hover.person.birth)}`:''}</div>}
  </div><div className="axis"><div className="dated-axis">{ticks(range).filter(t=>!isFull || (t-range[0])/(range[1]-range[0]||1)<.965).map(t=><span key={t} style={{left:`${(t-range[0])/(range[1]-range[0]||1)*100}%`}}>{yearLabel(t)}</span>)}</div>{isFull&&<span className="undated">Undated</span>}</div></>}</Suspense></div></div>
 {person&&<section className="person-panel"><div><strong>{person.name}</strong><p>{person.role||"Unknown occupation"} · {person.birth===null?"Birth unknown":`${person.approximate?"c. ":""}${yearLabel(person.birth)}`}{person.death!==null?` – ${yearLabel(person.death)}`:""} · {number(person.edition_count)} Wikipedia {person.edition_count===1?'edition':'editions'}</p><p>{wiki?<a href={wiki} target="_blank" rel="noreferrer">Open Wikipedia ↗</a>:person.qid?<a href={`https://www.wikidata.org/wiki/${person.qid}`} target="_blank" rel="noreferrer">Open Wikidata ↗</a>:""}</p></div><Button variant="ghost" color="gray" onClick={closePerson}>Close</Button></section>}</>}

 </main>;
}
function Bars({ histogram, logScale, colorFor, selected, other, dark, opacity }: {
  histogram: Histogram; logScale: boolean; colorFor: ColorResolver;
  selected: number[]; other: number[]; dark: boolean; opacity: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const context = canvas.getContext('2d')!;
    const visible = new Set(selected);
    if (other.some(id => visible.has(id))) visible.add(-1);

    function draw() {
      const ratio = Math.min(devicePixelRatio, 2);
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      context.scale(ratio, ratio);
      context.fillStyle = dark ? '#1d2531' : '#edf0f4';
      context.fillRect(0, 0, width, height);
      if (logScale) {
        context.fillStyle = dark ? '#3a4658' : '#dce1ea';
        for (const tick of histogram.ticks) {
          context.fillRect(0, height * (1 - tick.position), width, 1);
        }
      }
      for (const bin of histogram.bins) {
        for (const segment of bin.segments) {
          context.globalAlpha = (visible.size && !visible.has(segment.id) ? .15 : 1) * opacity;
          context.fillStyle = colorFor(segment.id);
          context.fillRect(bin.left * width, (1 - segment.top) * height,
            (bin.right - bin.left) * width, (segment.top - segment.bottom) * height);
        }
      }
      context.globalAlpha = 1;
    }

    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [histogram, logScale, colorFor, selected, other, dark, opacity]);

  return <>
    <canvas ref={ref} className="points-canvas" aria-label={logScale ? 'People counts on a logarithmic scale' : 'People shares'} />
    {logScale && <div className="count-axis" aria-label="Logarithmic count axis">
      {histogram.ticks.map(tick => <span key={tick.value} style={{ bottom: `${tick.position * 100}%` }}>
        {compact(tick.value)}
      </span>)}
      <span className="scale-label">log</span>
    </div>}
  </>;
}
createRoot(document.getElementById('root')!).render(<App/>);

