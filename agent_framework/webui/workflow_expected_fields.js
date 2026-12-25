'use strict';

// These hints only determine the initial selection. A user can still check
// an ID or timestamp that is meaningful for the particular test case.
function flowExpectedKeyReason(key){
  // Split camelCase before folding case. Keep "valid" and "grid" intact.
  const words=key.trim().replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().replace(/[^a-z0-9]+/g,' ');
  if(/(?:^| )(?:id|uuid|guid)s?$/.test(words)||/^(?:user|request|trace|run|session)id$/.test(words)||
      /(?:唯一标识|标识符|编号)$/.test(key))return '标识符';
  const name=words.replace(/ (?:ns|us|ms|s|seconds|milliseconds)$/,'');
  if(/(?:^| )(?:time ?stamp|ts)$/.test(name)||/^(?:time|date ?time|now|epoch)$/.test(name)||
      /(?:^| )(?:created?|updated?|modified|start(?:ed)?|end(?:ed)?|finished|completed|generated|published|deleted|expire[sd]?|sent|received|executed|server|current) ?(?:at|time|date)$/.test(name)||
      /(?:时间戳|(?:创建|更新|修改|开始|结束|完成|生成|执行|过期|当前)时间)$/.test(key))return '时间戳';
  return '';
}
function flowExpectedValueReason(value){
  if(typeof value!=='string')return '';
  if(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))return '标识符';
  // Match an entire timestamp with a zone, never a business date, count or
  // sentence containing a time. Parsing alone normalizes impossible dates.
  if(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)){
    const day=value.slice(0,10);
    if(Number.isFinite(Date.parse(day))&&new Date(day).toISOString().startsWith(day))return '时间戳';
  }
  return '';
}
function flowExpectedValueError(value){
  if(typeof value==='number'){
    if(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value))return '数字超出可精确表示的范围';
  }else if(typeof value==='string'){
    if(/[\0\uD800-\uDFFF]/u.test(value))return '预期值包含无效字符';
    if(new TextEncoder().encode(JSON.stringify(value)).length>48000)return '单个预期值不能超过 48,000 字节';
  }else if(!['object','boolean'].includes(typeof value))return '无效的 JSON 值';
  return '';
}

// Only emit leaves. Checking a nonempty parent would also assert its
// unchecked children. Empty containers have a meaningful value of their own.
function flowExpectedFields(output){
  const fields=[];
  function visit(value,path,depth,reason,invalid){
    const keys=value!==null&&typeof value==='object'?Object.keys(value):[];
    if(!keys.length){
      reason=reason||flowExpectedValueReason(value);
      invalid=invalid||(!path?'请选择具体的输出字段':flowExpectedValueError(value));
      fields.push({path,value,dynamic:!!reason,reason,invalid});
      return;
    }
    for(const key of keys){
      const part=Array.isArray(value)?'['+key+']':/^[A-Za-z_$][\w$]*$/.test(key)?
        (path?'.':'')+key:'['+JSON.stringify(key)+']';
      const next=path+part;
      let error=invalid;
      if(!error&&depth>=32)error='字段路径不能超过 32 层';
      if(!error&&/[\0\uD800-\uDFFF]/u.test(key))error='字段名包含无效字符';
      if(!error&&next.length>1024&&[...next].length>1024)error='字段路径不能超过 1,024 个字符';
      visit(value[key],next,depth+1,reason||flowExpectedKeyReason(key),error);
    }
  }
  visit(output,'',0,'','');
  return fields;
}
