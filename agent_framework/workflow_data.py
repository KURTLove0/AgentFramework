"""Deterministic workflow data nodes. Their outputs have no child Agent task."""
import time

from .contracts import canonical,digest
from .knowledge import KnowledgeUnavailable,SPACE
from .workflow_rules import ancestors,output_content


def retrieval_sources(node,graph,states,outputs):
    """Pin active search ancestors, including those used by indirect references."""
    sources={}
    for key in ancestors(node,graph,states):
        if graph[key].get('type')!='retrieval':continue
        for citation in outputs[key]['artifact'].get('citations',[]):
            sources[citation['asset_ref']]=citation['content_hash']
    return [{'ref':ref,'content_hash':sources[ref]} for ref in sorted(sources)]


def _result(items,citations):
    return {'content':'\n'.join(item['content'] for item in items),
            'items':items,'count':len(items),'citations':citations}


def _excerpts(assets):
    # Reserve space for user instructions in a 2,000-character goal. Keep
    # exact version identifiers so every excerpt can be checked on resume.
    limit=1500//max(1,len(assets))
    items=[{'ref':a['ref'],'title':a['title'],'content':a['content']['text'][:limit]} for a in assets]
    citations=[{'asset_ref':a['ref'],'title':a['title'],'content_hash':a['content_hash']} for a in assets]
    return _result(items,citations)


def retrieve(library,access,config):
    hits=library.search(access,config['query'],limit=50)['items']
    return _excerpts([a for a in hits if a['kind']=='KNOWLEDGE'][:config['top_k']])


def verified_retrieval(library,access,output,config):
    """Recheck frozen versions, never silently substitute newer search hits."""
    if not isinstance(output,dict) or not isinstance(output.get('citations'),list):return False
    if len(output['citations'])>config['top_k']:return False
    try:
        assets=[library.get(access,c['asset_ref']) for c in output['citations']]
    except (KeyError,TypeError,ValueError,KnowledgeUnavailable):
        return False
    now=time.time()
    if any(a['kind']!='KNOWLEDGE' or a['status']!='PUBLISHED' or a['space_ref']!=SPACE
           or not a['effective_at']<=now<a['effective_until'] for a in assets):return False
    return _excerpts(assets)==output


def merge(incoming,outputs):
    # Carry the immediate parents' text, not nested copies of prior items.
    items=[];citations={}
    for key in incoming:
        report=outputs[key]['artifact']
        items.append({'node_id':key,'content':output_content(report)})
        for citation in report.get('citations',[]):
            citations[digest(citation)]=citation
    result=_result(items,list(citations.values()))
    if len(canonical(result).encode())>48000:
        raise ValueError('分支汇合结果超过 48,000 字节，请分组汇合或精简上游内容')
    return result
