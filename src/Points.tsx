import { useEffect, useRef } from 'react';
import type { ColorResolver, Metadata, Range, Summary } from './model';

export function Points({ points, meta, summary, codes, range, order, selected, other, colorFor, dark, opacity }: { points: ArrayBuffer; meta: Metadata; summary: Summary; codes: Uint16Array; range: Range; order: number[]; selected: number[]; other: number[]; colorFor: ColorResolver; dark:boolean; opacity:number }) {
 const ref = useRef<HTMLCanvasElement>(null);
 useEffect(() => {
  const canvas = ref.current!;
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) return;
  const vertex = `#version 300 es
  precision highp float; precision highp int;
  layout(location=0) in uvec4 point; layout(location=1) in uint group;
  uniform ivec2 years; uniform float lanes; uniform float ratio; uniform float graphOpacity; uniform sampler2D categoryData;
  out vec3 color; out float alpha;
  uint hash(uint n){ n=(n^(n>>16u))*0x45d9f3bu; n=(n^(n>>16u))*0x45d9f3bu; return n^(n>>16u); }
  void main(){ gl_Position=vec4(-2.,-2.,0.,1.); gl_PointSize=1.; color=vec3(0.); alpha=0.; if(group==65535u || group>=2048u) return; vec4 category=texelFetch(categoryData,ivec2(int(group),0),0); if(category.x<0.) return;
   int yr=int(point.x<<16u)>>16; uint seed=hash(uint(gl_VertexID)+1u); float x=yr == -32768 ? .975 : .94*(float(yr-years.x)+.1+.8*float(seed&65535u)/65535.)/float(years.y-years.x+1);
   float y=(mod(category.x, 10000.)+.08+.84*float(seed>>16u)/65535.)/lanes;
   gl_Position=vec4(x*2.-1.,1.-2.*y,0.,1.); gl_PointSize=2.5*ratio; color=category.yzw; alpha=(category.x>=10000. ? .12 : .8)*graphOpacity; }`;
  const fragment = `#version 300 es
  precision highp float; in vec3 color; in float alpha; out vec4 outColor; void main(){if(length(gl_PointCoord-.5)>.5) discard; outColor=vec4(color,alpha);}`;
  function shader(type:number, text:string){ const s=gl!.createShader(type)!; gl!.shaderSource(s,text); gl!.compileShader(s); if(!gl!.getShaderParameter(s,gl!.COMPILE_STATUS)) throw Error(gl!.getShaderInfoLog(s) || 'Shader error'); return s; }
  const program=gl.createProgram()!; const vs=shader(gl.VERTEX_SHADER,vertex), fs=shader(gl.FRAGMENT_SHADER,fragment); gl.attachShader(program,vs);gl.attachShader(program,fs);gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) || 'WebGL link error');
  gl.useProgram(program);
  const buffer=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,buffer); gl.bufferData(gl.ARRAY_BUFFER,points,gl.STATIC_DRAW); gl.enableVertexAttribArray(0);gl.vertexAttribIPointer(0,4,gl.UNSIGNED_INT,16,0);
  const cb=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,cb);gl.bufferData(gl.ARRAY_BUFFER,codes,gl.STATIC_DRAW);gl.enableVertexAttribArray(1);gl.vertexAttribIPointer(1,1,gl.UNSIGNED_SHORT,2,0);
  const lookup=new Float32Array(2048*4); for(let i=0;i<2048;i++) lookup[i*4]=-1;
  for(const [i,id] of order.entries()){for(const actual of id === -1 ? other : [id]) {const hex=colorFor(id);lookup[actual*4]=i+(selected.length&&!selected.includes(actual)?10000:0);for(let j=0;j<3;j++)lookup[actual*4+j+1]=parseInt(hex.slice(1+j*2,3+j*2),16)/255;}}
  const texture=gl.createTexture();gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,2048,1,0,gl.RGBA,gl.FLOAT,lookup);
  const u=(s:string)=>gl.getUniformLocation(program,s);gl.uniform1i(u('categoryData'),0);gl.uniform2iv(u('years'),range);gl.uniform1f(u('lanes'),Math.max(order.length,1));gl.uniform1f(u('graphOpacity'),opacity);
  gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
  const draw=()=>{const d=Math.min(devicePixelRatio,2);canvas.width=canvas.clientWidth*d;canvas.height=canvas.clientHeight*d;gl.viewport(0,0,canvas.width,canvas.height);gl.uniform1f(u('ratio'),d);gl.clearColor(dark ? .071 : 1,dark ? .09 : 1,dark ? .125 : 1,1);gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.POINTS,summary.first,summary.last-summary.first);if(summary.includeUndated)gl.drawArrays(gl.POINTS,meta.dated,meta.rows-meta.dated);};
  const observer=new ResizeObserver(draw);observer.observe(canvas);draw();return()=>{observer.disconnect();gl.deleteTexture(texture);gl.deleteBuffer(buffer);gl.deleteBuffer(cb);gl.deleteProgram(program);gl.deleteShader(vs);gl.deleteShader(fs);};
 },[points,meta,summary,codes,range,order,selected,other,colorFor,dark,opacity]);
 return <canvas ref={ref} className="points-canvas" aria-label="Individual biographies" />;
}

