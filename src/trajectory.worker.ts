type Point = [number, number];
let locations: Float32Array;
function intersect(a:Point,b:Point,c:Point,d:Point) {
 const cross=(u:Point,v:Point,w:Point)=>(v[0]-u[0])*(w[1]-u[1])-(v[1]-u[1])*(w[0]-u[0]);
 const p=cross(a,b,c),q=cross(a,b,d),r=cross(c,d,a),s=cross(c,d,b);
 if(Math.max(a[0],b[0])<Math.min(c[0],d[0])||Math.max(c[0],d[0])<Math.min(a[0],b[0])||Math.max(a[1],b[1])<Math.min(c[1],d[1])||Math.max(c[1],d[1])<Math.min(a[1],b[1]))return false;
 return p*q<=0&&r*s<=0;
}
self.onmessage=({data}:MessageEvent)=>{
 if(data.type==='init'){locations=new Float32Array(data.locations);return;}
 const {codes,first,last,undated,dated,rows,stroke}=data;
 const found:number[]=[];
 const spans=undated?[[first,last],[dated,rows]]:[[first,last]];
 for(const [start,end] of spans)for(let i=start;i<end;i++){
  if(codes[i]===65535)continue;
  const j=i*4,bx=locations[j],by=locations[j+1],dx=locations[j+2],dy=locations[j+3];
  if(!Number.isFinite(bx)||!Number.isFinite(by)||!Number.isFinite(dx)||!Number.isFinite(dy))continue;
  const delta=((dx-bx+540)%360)-180;
  let hit=false;
  for(const shift of [-360,0,360]){
   const a:Point=[(bx+shift)/180,by/90],b:Point=[(bx+delta+shift)/180,dy/90];
   for(let k=1;k<stroke.length;k++){if(intersect(a,b,stroke[k-1],stroke[k])){hit=true;break;}}
   if(hit)break;
  }
  if(hit)found.push(i);
 }
 const indices=Uint32Array.from(found);postMessage({id:data.id,indices}, {transfer:[indices.buffer]});
};
