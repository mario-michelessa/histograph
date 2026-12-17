import { STRIDE, UNDATED } from './model';
import type { Metadata } from './model';

// The payloads are explicitly compressed. Static hosts need no special headers.
export async function binary(path:string, signal?:AbortSignal){
  const response=await fetch('./dataset/'+path+'.dat',{signal});
  if(!response.ok||!response.body)throw Error('Could not load '+path);
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
export async function jsonData<T>(path:string):Promise<T>{
  return JSON.parse(new TextDecoder().decode(await binary(path)));
}

// Each pack holds 40 separately gzipped blocks of up to 2,048 people.
const offsets=new Map<string,Promise<Uint32Array>>();
const fullPacks=new Map<string,ArrayBuffer>();
export async function readBlock(kind:'bio'|'neighbors',block:number,signal?:AbortSignal){
  let index=offsets.get(kind);
  if(!index){
    index=binary(kind+'/offsets').then(b=>new Uint32Array(b)).catch(e=>{offsets.delete(kind);throw e;});
    offsets.set(kind,index);
  }
  const table=await index,pack=Math.floor(block/40);
  const start=table[block+pack],end=table[block+pack+1];
  if(!(end>start))throw Error('Invalid block index');
  const path='./dataset/'+kind+'/pack-'+pack+'.dat';
  let whole=fullPacks.get(path);
  let compressed:ArrayBuffer;
  if(!whole){
    const response=await fetch(path,{signal,headers:{Range:'bytes='+start+'-'+(end-1)}});
    if(!response.ok)throw Error('Missing '+kind);
    const bytes=await response.arrayBuffer();
    if(response.status===206){
      if(bytes.byteLength!==end-start)throw Error('Incomplete block');
      compressed=bytes;
    }else{
      // Static hosts without byte-range support return the entire pack.
      if(fullPacks.size>=4)fullPacks.delete(fullPacks.keys().next().value!);
      fullPacks.set(path,bytes);
      compressed=bytes.slice(start,end);
    }
  }else compressed=whole.slice(start,end);
  const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}
export async function timeline(){
  const [meta,continents]=await Promise.all([jsonData<Metadata>('meta'),binary('continent')]);
  if(meta.version!==2||continents.byteLength!==meta.rows)throw Error('Inconsistent timeline');
  const points=new ArrayBuffer(meta.rows*STRIDE);
  const words=new Uint32Array(points), codes=new Uint8Array(continents);
  let year=0;
  for(let i=0;i<meta.rows;i++){
    while(year<meta.yearOffsets.length-1&&i>=meta.yearOffsets[year+1])year++;
    words[i*4]=(i<meta.dated?meta.minYear+year:UNDATED)&65535;
    words[i*4+3]=codes[i]<<8;
  }
  return {meta,points};
}

type Row=[string,string,number|null,number|null,number,string,number,string|number];
const blocks=new Map<number,Promise<Row[]>>();
export async function biography(index:number){
  const block=Math.floor(index/2048);
  let pending=blocks.get(block);
  if(!pending){
    pending=readBlock('bio',block).then(b=>JSON.parse(new TextDecoder().decode(b)) as Row[])
      .catch(e=>{blocks.delete(block);throw e;});
    blocks.set(block,pending);
    if(blocks.size>12)blocks.delete(blocks.keys().next().value!);
  }
  const [name,qid,birth,death,approximate,role,edition_count,site]=(await pending)[index%2048];
  const wiki=typeof site==='number'?'https://en.wikipedia.org/?curid='+site:
    site?'https://www.wikidata.org/wiki/Special:GoToLinkedPage/'+encodeURIComponent(site)+'/'+encodeURIComponent(qid):null;
  return {name,qid,birth,death,approximate:!!approximate,role,edition_count,wiki};
}

let country:Promise<ArrayBuffer>|undefined;
export function countryData(){
  return country??=binary('country').catch(e=>{country=undefined;throw e;});
}
