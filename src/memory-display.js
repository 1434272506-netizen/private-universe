import {memories as suppliedMemories,photoInspirations} from './personal-content.js';
export {photoInspirations};

const records=value=>Array.isArray(value)?value.filter(v=>v&&typeof v==='object'&&!Array.isArray(v)):[];
const nonempty=value=>typeof value==='string'&&value.trim();
export function memoryDisplay(record){
  const supplied=records(suppliedMemories).find(v=>v.id&&v.id===record.id);
  const inspiration=photoInspirations[record.id];
  return {...record,
    caption:nonempty(record.caption)?record.caption:supplied?.caption||'',
    alt:nonempty(record.alt)?record.alt:supplied?.alt||'',
    date:nonempty(record.date)?record.date:supplied?.date||'',
    title:record.caption||supplied?.alt||inspiration?.title||record.alt||'一张照片'};
}
export function mergeDisplayMemories(local){
  const photos=[],seen=new Map();
  for(const record of records(suppliedMemories)){
    const key=record.id||record.image;
    if(key&&seen.has(key))continue;
    if(key)seen.set(key,photos.length);photos.push(record);
  }
  for(const record of records(local)){
    // loadLocalContent only creates these URLs from validated IndexedDB photo Blobs.
    const editable=typeof record.image==='string'&&record.image.startsWith('blob:');
    const key=record.id||record.image,index=key?seen.get(key):undefined;
    if(index!==undefined){if(editable)photos[index]={...photos[index],...memoryDisplay(record),editable:true};}
    else {if(key)seen.set(key,photos.length);photos.push({...memoryDisplay(record),editable});}
  }
  return photos;
}
