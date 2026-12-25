'use strict';

// Walk JSON in field order, treating object keys as an unordered set and array
// indices as significant. A zero limit answers "different?" at the first change.
function flowOutputDiff(before,after,limit=80){
  const changes=[];
  function visit(left,right,path){
    if(left===right)return false;
    const array=Array.isArray(left);
    if(left!==null&&right!==null&&typeof left==='object'&&typeof right==='object'&&array===Array.isArray(right)){
      const keys=new Set([...Object.keys(left),...Object.keys(right)]);
      for(const key of keys){
        const field=array?'['+key+']':/^[a-zA-Z_$][\w$]*$/.test(key)?
          (path?'.':'')+key:'['+JSON.stringify(key)+']';
        if(visit(Object.hasOwn(left,key)?left[key]:undefined,
          Object.hasOwn(right,key)?right[key]:undefined,path+field))return true;
      }
      return false;
    }
    if(changes.length>=limit)return true;
    changes.push({path:path||'$',before:left,after:right});
    return false;
  }
  const truncated=visit(before,after,'');
  return {changes,truncated};
}

function flowCompareRuns(nodes,baseline,current){
  // The worker records visited nodes in execution order. A stopped run may
  // leave some nodes off that list, and a pin can prune an entire branch.
  const graph=new Map(nodes.map(node=>[node.id,node]));
  const order=new Set([...(current?.order||[]),...(baseline?.order||[]),...graph.keys()]);
  const rows=[];
  let failedId=null,firstChangeId=null,firstPinnedId=null,slowestId=null,longest=0;

  function route(row){
    if(row?.status==='SKIPPED'||row?.status==='BLOCKED')return row.status;
    if(row?.status==='SUCCEEDED'||row?.status==='FAILED')return row.pinned?'fixed':'executed';
    return null;
  }
  function pathChanged(node,a,b){
    const left=route(a),right=route(b);
    if(!left||!right)return false;
    if(left!==right)return true;
    // A skipped join may record candidate inputs, but never took that path.
    if(left==='SKIPPED'||left==='BLOCKED')return false;
    if(node.type==='if'){
      const x=a.routing?.matched??a.output?.matched,y=b.routing?.matched??b.output?.matched;
      if(typeof x==='boolean'&&typeof y==='boolean'&&x!==y)return true;
    }
    // History can retain just the edge IDs when an artifact becomes unavailable.
    if(a.output_unavailable&&!a.input_ids||b.output_unavailable&&!b.input_ids)return false;
    const incoming=row=>new Set(row.input_ids??row.inputs?.map(i=>i.node_id));
    const from=incoming(a),to=incoming(b);
    return from.size!==to.size||[...from].some(id=>!to.has(id));
  }
  function visible(run,row){
    return row?.status==='SUCCEEDED'&&!run?.output_unavailable&&!row.output_unavailable&&row.output!=null;
  }
  function elapsed(item){
    if(item?.status!=='SUCCEEDED'&&item?.status!=='FAILED')return null;
    return Number.isFinite(item.duration_ms)&&item.duration_ms>=0?item.duration_ms:null;
  }
  function duration(row){
    return row?.pinned||row?.reused?null:elapsed(row);
  }
  function difference(a,b){
    return a===null||b===null?null:b-a;
  }
  for(const id of order){
    const node=graph.get(id);
    if(!node)continue;
    const a=baseline?.nodes?.[id],b=current?.nodes?.[id];
    const failed=b?.status==='FAILED'||current?.failed_node_id===id;
    const recovered=a?.status==='FAILED'&&b?.status==='SUCCEEDED';
    const routeChanged=pathChanged(node,a,b);
    const outputChanged=visible(baseline,a)&&visible(current,b)&&flowOutputDiff(a.output,b.output,0).truncated;
    const prior=duration(a),now=duration(b),deltaMs=difference(prior,now);
    const slower=deltaMs!==null&&deltaMs>=100&&deltaMs>=prior*0.5;
    if(failed&&(!failedId||current?.failed_node_id===id))failedId=id;
    if(routeChanged||outputChanged||recovered){
      if(a.pinned&&b.pinned)firstPinnedId??=id;
      else firstChangeId??=id;
    }
    if(now!==null&&now>longest){longest=now;slowestId=id;}
    rows.push({id,failed,recovered,routeChanged,outputChanged,deltaMs,slower});
  }
  return {rows,failedId,firstChangeId:firstChangeId??firstPinnedId,slowestId,
    durationDeltaMs:difference(elapsed(baseline),elapsed(current))};
}
