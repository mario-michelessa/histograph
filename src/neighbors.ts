import { readBlock } from './staticData';
export const linkColors = (dark:boolean) => dark
  ? ['#ffad68','#65caff','#d9a1ff'] : ['#da5000','#0364db','#9436c9'];

export async function neighbors(index:number, count:number, degree:number, signal:AbortSignal) {
  const block = Math.floor(index/2048);
  const buffer = await readBlock('neighbors',block,signal);
  const counts = new Uint32Array(buffer,0,Math.min(2048,count-block*2048));
  const bytes = new Uint8Array(buffer,counts.byteLength);
  const lists:number[][] = [[],[],[]];
  let pos=0;
  for(let i=0;i<index%2048;i++){
    for(let j=0;j<counts[i];j++) while(bytes[pos++]>=128){}
  }
  let id=0;
  for(let i=0;i<counts[index%2048];i++){
    let code=0, shift=0, b;
    do {
      if(pos>=bytes.length||shift>21)throw Error('Invalid neighbor data');
      b=bytes[pos++];code|=(b&127)<<shift;shift+=7;
    }while(b>=128);
    id+=code>>>2;
    if(id>=count||id===index)throw Error('Invalid neighbor');
    lists[(code&3)-1].push(id);
  }
  if(lists[0].length+lists[1].length+2*lists[2].length!==degree)throw Error('Degree mismatch');
  return lists;
}
