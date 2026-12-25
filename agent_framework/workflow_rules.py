"""Closed routing predicates and scoped RAG configuration; never execute expressions."""
from graphlib import CycleError,TopologicalSorter
import re

from .agents import text
from .contracts import canonical,identifier
from .structured import SECTIONS

FIELDS={'risk_level','citations_count','answer','content'}
OPS={'eq','ne','gte','lte','contains','not_contains'}
# Version 1 tested the literal 'content' key; version 2 uses the same
# readable body as variable expansion and branch merges.
ROUTING_VERSION=2
# Closed output paths. Each [] stands for one zero-based array index. A
# merge can carry citations from both knowledge searches and Agent reports.
COMMON_FIELDS={'content','citations_count','citations','citations[]','citations[].asset_ref','citations[].content_hash'}
AGENT_CITATIONS={'citations[].quote','citations[].evidence_ref'}
AGENT_FIELDS=COMMON_FIELDS|AGENT_CITATIONS|{'answer','question','title','risk_level','limitations','limitations[]',
    'change_id','source_version','task_ref','standard_ref','sections','claims','claims[]','claims[].path',
    'claims[].evidence_ref','claims[].value','claims[].value[]','claims[].value.passed','claims[].value.failed'
    }|{'sections.'+key for key in SECTIONS}
DATA_FIELDS=COMMON_FIELDS|{'items','items[]','items[].content','count','citations[].title'}
OUTPUT_FIELDS={None:AGENT_FIELDS,'retrieval':DATA_FIELDS|{'items[].title','items[].ref'},
               'merge':DATA_FIELDS|AGENT_CITATIONS|{'items[].node_id'}}
VARIABLE_START=re.compile(r'\{\{\s*nodes\b')
# IDs can contain dots. Match only registered path suffixes, so e.g.
# "review.one.sections.summary" belongs to the node "review.one".
_paths=set.union(*OUTPUT_FIELDS.values())|{'matched'}
_paths_pattern='|'.join(re.escape(p).replace(r'\[\]',r'\[(?:0|[1-9][0-9]*)\]') for p in sorted(_paths))
VARIABLE=re.compile(r'\{\{\s*nodes\.([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\.('+_paths_pattern+r')\s*\}\}')


def validate_graph(nodes):
    """Validate the full graph before loading profiles. Only IF outputs have named ports."""
    if not isinstance(nodes,list) or not nodes:raise ValueError('工作流至少需要一个节点')
    common={'id','name','depends_on'}
    agents=common|{'agent_id','agent_revision','goal'}
    branches=set()
    dependencies={}
    for node in nodes:
        if not isinstance(node,dict):raise ValueError('节点格式无效')
        kind=node.get('type')
        if kind=='if':
            required=common|{'type','condition'}
            if not required<=node.keys()<=required|{'input_ports'} or node['condition'] is None:
                raise ValueError('条件分支需要独立的判断条件，无需执行智能体')
        elif kind=='retrieval':
            required=common|{'type','retrieval'}
            if not required<=node.keys()<=required|{'input_ports','join'} or node['retrieval'] is None:
                raise ValueError('知识检索只需查询词、检索条数和上游配置')
        elif kind=='merge':
            required=common|{'type','join'}
            if not required<=node.keys()<=required|{'input_ports'}:
                raise ValueError('分支汇合需要上游节点和汇合方式')
        elif not agents<=node.keys()<=agents|{'condition','join','retrieval','input_ports'}:
            raise ValueError('节点必须指定 Agent 版本、目标及依赖')
        key=identifier(node['id'])
        if key in dependencies:raise ValueError('节点 ID 不能重复')
        node['name']=text(node['name'],'节点名称',100)
        parents=node['depends_on']
        if not isinstance(parents,list) or any(not isinstance(p,str) for p in parents) or len(parents)!=len(set(parents)):
            raise ValueError('节点依赖无效')
        dependencies[key]=parents
        if kind=='if':
            if len(parents)!=1:raise ValueError('条件分支需要一个直接上游节点')
            branches.add(key)
        elif kind=='merge' and not parents:
            raise ValueError('分支汇合至少需要一个上游节点')
        elif not kind:
            identifier(node['agent_id'])
            node['goal']=text(node['goal'],'节点目标',2000)
        validate_options(node)
    for node in nodes:
        parents=set(node['depends_on'])
        if not parents<=dependencies.keys() or node['id'] in parents:raise ValueError('依赖须引用其他已存在的节点')
        ports=node.get('input_ports',{})
        if not isinstance(ports,dict) or ports.keys()!=parents & branches or any(p not in ('true','false') for p in ports.values()):
            raise ValueError('每个条件分支上游必须且只能选择 true 或 false 输出端口')
    try:order=list(TopologicalSorter(dependencies).static_order())
    except CycleError:raise ValueError('工作流存在循环依赖') from None
    validate_variables({n['id']:n for n in nodes},order)


def active_parents(node,states):
    """A completed IF is active only on the edge matching its routing decision."""
    ports=node.get('input_ports',{})
    return [key for key in node['depends_on'] if states[key]['status']=='SUCCEEDED'
            and (key not in ports or states[key]['routing']['matched'] is (ports[key]=='true'))]


def ancestors(node,nodes,states=None):
    """Only paths whose every edge was active may supply values at runtime."""
    seen=set()
    stack=[node]
    while stack:
        current=stack.pop()
        for key in current['depends_on'] if states is None else active_parents(current,states):
            if key not in seen:
                seen.add(key)
                stack.append(nodes[key])
    return seen


def validate_variables(nodes,order):
    fields={}
    for key in order:
        node=nodes[key]
        if node.get('type')=='if':
            fields[key]=fields[node['condition']['source']]|{'matched'}
        else:
            fields[key]=OUTPUT_FIELDS[node.get('type')]
        sources=None
        for template in (node.get('goal'),(node.get('retrieval') or {}).get('query'),
                         (node.get('condition') or {}).get('value')):
            if not isinstance(template,str):continue
            # Reserve only the nodes namespace. Other literal template syntax
            # in a previously saved goal is not a workflow expression.
            for start in VARIABLE_START.finditer(template):
                match=VARIABLE.match(template,start.start())
                if not match:raise ValueError('节点「'+node['name']+'」的变量格式无效，应为 {{nodes.节点ID.字段}}')
                source,field=match.groups()
                if sources is None:sources=ancestors(node,nodes)
                if source not in sources:raise ValueError('变量必须引用已连接的上游节点：'+source)
                if re.sub(r'\[[0-9]+\]','[]',field) not in fields[source]:
                    raise ValueError('上游节点不支持此输出变量：'+source+'.'+field)


def _body(report):
    """Readable body for an Agent deliverable, a search or a merge."""
    sections=report.get('sections')
    summary=sections.get('summary') if isinstance(sections,dict) else None
    for value in (report.get('content'),report.get('answer'),summary):
        if isinstance(value,str):return value
    return None


def output_content(report):
    value=_body(report)
    if value is not None:return value
    raise ValueError('上游结果缺少可用正文')


def expand_value(template,node,nodes,states,outputs,*,comparison=False):
    """One substitution pass, never interpret templates embedded in data."""
    if not isinstance(template,str) or not VARIABLE.search(template):return template
    sources=ancestors(node,nodes,states)
    def substitute(match):
        source,field=match.groups()
        if source not in sources or source not in outputs:
            raise ValueError('变量依赖的上游路径已跳过或未命中：'+source)
        report=outputs[source]['artifact']
        if field=='content':return output_content(report)
        if field=='matched':value=states[source]['routing']['matched']
        elif field=='citations_count':value=len(report.get('citations',[]))
        elif field=='citations':value=report.get('citations',[])
        elif field=='answer':value=report.get('answer',report.get('content'))
        else:
            value=report
            for part in re.findall(r'[a-z_]+|[0-9]+',field):
                if part.isdigit():
                    index=int(part)
                    value=value[index] if isinstance(value,list) and index<len(value) else None
                else:value=value.get(part) if isinstance(value,dict) else None
                if value is None:break
        if value is None:raise ValueError('上游结果缺少变量：'+source+'.'+field)
        return value if isinstance(value,str) else canonical(value)
    value=VARIABLE.sub(substitute,template)
    if len(value)>(1000 if comparison else 2000) or '\x00' in value:
        raise ValueError('节点「'+node['name']+'」变量替换后的文本过长或无效')
    if comparison:return value
    if not value.strip():raise ValueError('节点「'+node['name']+'」变量替换后的文本为空')
    return value.strip()

def retrieval_config(value):
    if not isinstance(value,dict) or set(value)!={'query','top_k'}:
        raise ValueError('RAG 配置需要查询词和 Top K')
    if type(value['top_k']) is not int or not 1<=value['top_k']<=8:
        raise ValueError('Top K 必须为 1–8 的整数')
    return {'query':text(value['query'],'检索查询',2000),'top_k':value['top_k']}

def validate_options(node):
    if 'join' in node and node['join'] not in ('all','any'):raise ValueError('汇合方式必须为 all 或 any')
    if 'retrieval' in node and node['retrieval'] is not None:node['retrieval']=retrieval_config(node['retrieval'])
    condition=node.get('condition')
    if condition is None:return
    if not isinstance(condition,dict) or set(condition)!={'source','field','operator','value'}:raise ValueError('分支条件字段无效')
    if condition['source'] not in node['depends_on']:raise ValueError('分支来源必须是直接上游节点')
    field=condition['field'];op=condition['operator'];value=condition['value']
    if not isinstance(field,str) or not isinstance(op,str) or field not in FIELDS or op not in OPS:raise ValueError('仅支持已注册的分支字段与运算符')
    if field=='citations_count':
        if type(value) is not int or not 0<=value<=8 or op not in ('eq','ne','gte','lte'):raise ValueError('引用数量条件需要 0–8 的整数')
    elif not isinstance(value,str) or len(value)>1000 or op not in ('eq','ne','contains','not_contains'):raise ValueError('文本条件需要字符串与文本运算符')
    if op in ('contains','not_contains') and not value.strip():raise ValueError('正文匹配条件需要填写关键词')
    if field=='risk_level' and (value not in ('HIGH','MEDIUM','LOW') or op not in ('eq','ne')):raise ValueError('风险条件仅支持 HIGH/MEDIUM/LOW 的等于或不等于')

def matches(condition,report,*,routing_version=ROUTING_VERSION):
    field=condition['field'];value=condition['value'];op=condition['operator']
    actual=len(report.get('citations',[])) if field=='citations_count' else report.get(field)
    if field=='content' and routing_version>=2:actual=_body(report)
    if field=='answer' and actual is None:actual=report.get('content')
    # Missing data never opens a branch, including the not-equal operator.
    if actual is None:return False
    if op=='eq':return type(actual) is type(value) and actual==value
    if op=='ne':return type(actual) is type(value) and actual!=value
    if op=='contains':return isinstance(actual,str) and value in actual
    if op=='not_contains':return isinstance(actual,str) and value not in actual
    if type(actual) is not int:return False
    return actual>=value if op=='gte' else actual<=value
