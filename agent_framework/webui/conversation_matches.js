'use strict';

// Keep an offset per occurrence, never a DOM Range per occurrence. Offsets
// are UTF-16 code units so they can address individual browser text nodes.
const conversationMatches=(()=>{
 function scan(text,query){
  const word=query.trim();
  let offsets=new Uint32Array(0),count=0;
  if(word){
   const pattern=new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
   let match;
   while((match=pattern.exec(text))){
    if(count===offsets.length){
     const more=new Uint32Array(count?count*2:16);
     more.set(offsets);offsets=more;
    }
    offsets[count++]=match.index;
   }
  }
  return {count,offsets:count===offsets.length?offsets:offsets.slice(0,count)};
 }
 function clamp(total,position){return Math.max(0,Math.min(position,total-1));}
 function windowFor(total,position,limit=500){
  if(total<=0||limit<=0)return [0,0];
  const size=Math.min(total,limit);
  const start=Math.max(0,Math.min(total-size,clamp(total,position)-Math.floor(size/2)));
  return [start,start+size];
 }
 // Anchor to a particular message, even if earlier messages gain matches.
 function selection(groups,selected,position){
  let total=0;
  for(const {turn,role,offsets} of groups){
   if(selected?.turn===turn&&selected.role===role){
    let lo=0,hi=offsets.length;
    while(lo<hi){
     const mid=Math.floor((lo+hi)/2);
     if(offsets[mid]<selected.offset)lo=mid+1;else hi=mid;
    }
    if(lo<offsets.length&&offsets[lo]===selected.offset)return total+lo;
   }
   total+=offsets.length;
  }
  return total?clamp(total,position):-1;
 }
 return {scan,windowFor,selection};
})();
if(typeof module==='object'&&module.exports)module.exports=conversationMatches;
