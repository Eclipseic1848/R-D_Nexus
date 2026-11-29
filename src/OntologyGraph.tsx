import { lazy, Suspense, useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import OntologyGraphOverview from './OntologyGraphOverview.tsx';
import { buildOntologyGraph } from './ontologyGraphModel.ts';
import type { GraphEdge, GraphNode, OntologyCatalog } from './ontologyGraphModel.ts';
import './ontology-graph-page.css';

type Props = {
  catalog: OntologyCatalog;
  params: URLSearchParams;
  updateParams: (patch: Record<string, string | null>) => void;
  navigate: (route: string) => void;
};

const views = [['overview', '领域总览'], ['all', '全部类型'], ['scene', '业务场景']] as const;
const loadCanvas = () => import('./OntologyGraphCanvas.tsx');
const OntologyGraphCanvas = lazy(loadCanvas);
let definitionReturn = '';

function warmCanvas() {
  void loadCanvas().catch(() => {});
}

function matches(query: string, ...parts: string[]) {
  return parts.some(part => part.normalize('NFKC').toLowerCase().includes(query));
}

export default function OntologyGraph({ catalog, params, updateParams, navigate }: Props) {
  const graph = useMemo(() => buildOntologyGraph(catalog), [catalog]);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);
  const view = params.get('graphView') || 'overview';
  const scene = view === 'scene' ? graph.scenes.find(row => row.id === params.get('graphScene')) || graph.scenes[0] : undefined;
  const domain = view === 'all' ? graph.groups.find(row => row.id === params.get('graphDomain')) : undefined;
  const focus = view === 'focus';
  const overview = view === 'overview' || !views.some(([key]) => key === view) && !focus || view === 'scene' && !scene;
  const selected = graph.byId.get(params.get('graphNode') || '');
  const relation = catalog.relations[params.get('graphRelation') || ''];
  const edgeId = params.get('graphEdge') || '';
  const search = params.get('graphQ') || '';
  const query = search.normalize('NFKC').trim().toLowerCase();
  const inheritance = params.get('graphInheritance') !== 'off';
  const relationships = params.get('graphRelationships') !== 'off';
  const currentUrl = window.location.hash;
  useLayoutEffect(() => {
    if (!focusDetail.current && definitionReturn !== currentUrl) return;
    const returning = definitionReturn === currentUrl;
    if (returning) definitionReturn = '';
    focusDetail.current = false;
    if (returning) {
      const frame = requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
    heading.current?.focus();
  }, [currentUrl]);

  const choose = (patch: Record<string, string | null>) => updateParams({
    tab: 'graph', graphNode: null, graphEdge: null, graphRelation: null, ...patch,
  });
  function chooseView(next: string) {
    choose({ graphView: next, graphDomain: null, graphQ: null });
  }
  function chooseNode(id: string, keepScene = false, moveFocus = false) {
    focusDetail.current = moveFocus;
    choose({ graphView: keepScene && scene ? 'scene' : 'focus', graphDomain: null, graphQ: null, graphNode: id });
  }
  function chooseEdge(edge: GraphEdge, fromGroup = false, moveFocus = false) {
    focusDetail.current = moveFocus;
    choose({
      graphView: fromGroup ? 'focus' : view, graphDomain: fromGroup ? null : domain?.id || null,
      graphQ: null, graphNode: fromGroup ? edge.source : selected?.id || null,
      graphEdge: edge.id, graphRelation: fromGroup ? edge.relation || null : null,
    });
  }
  function openDefinition(tab: 'classes' | 'relations' | 'attributes' | 'rules', id: string) {
    definitionReturn = currentUrl;
    const key = tab === 'classes' ? 'selected' : 'definition';
    navigate('ontology/' + tab + '?' + new URLSearchParams({ tab, [key]: id }));
  }

  const name = (id: string) => graph.byId.get(id)?.label || graph.groups.find(group => group.id === id)?.label || id;
  const sceneLinks = scene ? graph.sceneEdges.get(scene.id) || [] : [];
  const incoming = graph.incoming.get(selected?.id || '') || [];
  const outgoing = graph.outgoing.get(selected?.id || '') || [];
  const related = relation ? graph.edges.filter(edge => edge.relation === relation.id) : [];
  const focusedIds = new Set([selected?.id, ...incoming.map(edge => edge.source), ...outgoing.map(edge => edge.target)]);
  for (const edge of related) { focusedIds.add(edge.source); focusedIds.add(edge.target); }
  const scenePositions = new Map(scene?.layout?.nodes.map(node => [node.id, { x: node.x, y: node.y }]));
  const sceneIds = new Set([...scenePositions.keys(), ...sceneLinks.flatMap(edge => [edge.source, edge.target])]);
  const activeNodes = scene ? graph.nodes.filter(node => sceneIds.has(node.id))
    : focus ? graph.nodes.filter(node => focusedIds.has(node.id))
    : domain ? graph.nodes.filter(node => node.group === domain.id) : graph.nodes;
  const nodes = activeNodes.map(node => ({ ...node, position: scenePositions.get(node.id) }));
  const nodeIds = new Set(nodes.map(node => node.id));
  const visibleEdges = (scene ? sceneLinks : focus ? [...new Set([...incoming, ...outgoing, ...related])] : graph.edges)
    .filter(edge => nodeIds.has(edge.source) && nodeIds.has(edge.target)
      && (edge.kind === 'inheritance' ? inheritance : relationships || edge.relation === relation?.id));
  const groupEdge = overview ? graph.groupEdges.find(edge => edge.id === edgeId) : undefined;
  const selectedEdge = overview ? undefined : (scene ? sceneLinks : graph.edges).find(edge => edge.id === edgeId);
  const relationDetails = relation || (selectedEdge?.relation ? catalog.relations[selectedEdge.relation] : undefined);
  const matchingNodes = query ? graph.nodes.filter(node => matches(query, node.label, node.id)) : activeNodes;
  const matchingRelations = query ? Object.values(catalog.relations).filter(item => matches(query, item.name, item.id)) : [];
  function chooseRelation(id: string) {
    focusDetail.current = true;
    choose({ graphView: 'focus', graphDomain: null, graphQ: null, graphRelation: id, graphRelationships: null });
  }

  function nodeList(items: GraphNode[], inScene = false) {
    return <ul className="ontology-graph-list">{items.map(node => <li key={node.id}>
      <button type="button" aria-pressed={selected?.id === node.id} onClick={() => chooseNode(node.id, inScene, true)}>
        <b>{node.label}</b><small>{node.id}</small>
      </button>
    </li>)}</ul>;
  }
  function edgeList(items: GraphEdge[], fromGroup = false) {
    return <ul className="ontology-graph-list">{items.map(edge => <li key={edge.id}>
      <button type="button" aria-pressed={edgeId === edge.id} onClick={() => chooseEdge(edge, fromGroup, true)}>
        <b>{edge.label}</b><small>{name(edge.source)} → {name(edge.target)}
          {edge.relation && ' · ' + catalog.relations[edge.relation].count}</small>
      </button>
    </li>)}</ul>;
  }
  function relatedList(label: string, items: GraphEdge[]) {
    const shown = items.filter(edge => edge.kind === 'inheritance' ? inheritance : relationships);
    return <details open={shown.length > 0 && shown.length <= 12}>
      <summary>{label} · {shown.length}</summary>
      {shown.length ? edgeList(shown) : <p className="muted">当前没有这类连接</p>}
    </details>;
  }

  const groupHeading = groupEdge && name(groupEdge.source) + ' → ' + name(groupEdge.target);
  const title = query ? '搜索结果' : groupHeading || relationDetails?.name || selectedEdge?.label || selected?.label
    || scene?.name || domain?.label || (overview ? '业务领域' : '业务对象类型');
  const label = overview ? '领域总览' : scene ? scene.name : domain?.label || (focus ? '关系探索' : '全部类型');
  const inheritanceCount = visibleEdges.filter(edge => edge.kind === 'inheritance').length;
  const visibleRelationCount = new Set(visibleEdges.flatMap(edge => edge.relation ? [edge.relation] : [])).size;
  return <div className="ontology-graph-page">
    <div className="ontology-graph-toolbar">
      <div className="ontology-graph-views" role="group" aria-label="模型图视图">
        {views.map(([key, text]) => <button type="button" key={key} aria-pressed={view === key || focus && key === 'all'}
          onPointerEnter={key === 'overview' ? undefined : warmCanvas} onFocus={key === 'overview' ? undefined : warmCanvas}
          onClick={() => chooseView(key)}>{text}</button>)}
      </div>
      <label className="search-input"><Search size={16} aria-hidden="true" />
        <input aria-label="搜索模型图" type="search" placeholder="搜索对象或关系" value={search}
          onChange={event => {
            const text = event.target.value;
            if (text.trim()) warmCanvas();
            updateParams({ graphQ: text || null });
          }} />
      </label>
      {scene && <select aria-label="选择业务场景" value={scene.id} onChange={event => choose({ graphScene: event.target.value, graphQ: null })}>
        {graph.scenes.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>}
    </div>
    <div className="ontology-graph-scope">
      <div className="ontology-graph-counts" role="status">{overview
        ? <><b>{graph.nodes.length} 个类型</b><span>{graph.groups.length - graph.groups.filter(group => group.id === 'Core').length} 个业务领域</span><span>{Object.keys(catalog.relations).length} 种对象关系</span></>
        : <><b>{label}</b><span>{nodes.length} 个类型</span><span>{inheritanceCount} 条继承</span>
          <span>{visibleRelationCount} 种关系</span><span>{visibleEdges.length - inheritanceCount} 条关系连接</span></>}</div>
      {!overview && <div className="ontology-graph-filters" role="group" aria-label="显示关系类型">
        {!scene && <label><input type="checkbox" checked={inheritance}
          onChange={event => updateParams({ graphInheritance: event.target.checked ? null : 'off', graphEdge: null })} />继承关系</label>}
        <label><input type="checkbox" checked={relationships}
          onChange={event => updateParams({ graphRelationships: event.target.checked ? null : 'off', graphEdge: null, graphRelation: null })} />对象关系</label>
        {view === 'all' && <select aria-label="筛选模型图领域" value={domain?.id || ''}
          onChange={event => choose({ graphDomain: event.target.value || null, graphQ: null })}>
          <option value="">全部领域</option>{graph.groups.map(group => <option value={group.id} key={group.id}>{group.label}</option>)}
        </select>}
      </div>}
    </div>
    <div className="ontology-graph-workspace">
      <div className="ontology-graph-figure">
        {overview ? <OntologyGraphOverview groups={graph.groups} edges={graph.groupEdges} selectedEdge={edgeId}
          onNode={id => choose({ graphView: 'all', graphDomain: id, graphQ: null })}
          onEdge={id => choose({ graphEdge: id, graphQ: null })} />
          : <Suspense fallback={<div className="ontology-graph-viewport ontology-graph-loading" role="status">正在打开关系图…</div>}>
            <OntologyGraphCanvas nodes={nodes} edges={visibleEdges}
              selectedNode={selected?.id} selectedEdge={edgeId} selectedEdges={related.map(edge => edge.id)}
              selectedNodes={related.flatMap(edge => [edge.source, edge.target])}
              layout={scene ? 'scene' : focus ? 'focus' : 'types'}
              layoutKey={[catalog.sourceVersion, scene?.id || domain?.id || view].join('/')}
              viewportKey={currentUrl} onNode={id => chooseNode(id, true)}
              onEdge={id => {
                const edge = visibleEdges.find(item => item.id === id);
                if (edge) chooseEdge(edge);
              }} />
          </Suspense>}
        <div className="ontology-graph-legend">
          {overview ? <span><i />跨领域关系</span>
            : <><span><i className="inheritance" />继承 · 是一种</span><span><i />对象关系 · 来源指向目标</span></>}
          {(focus || domain) && <button type="button" className="text-button" onClick={() => chooseView('all')}>查看完整模型</button>}
        </div>
      </div>
      <aside className="ontology-graph-detail" aria-label="图中对象与关系">
        <h3 ref={heading} tabIndex={-1}>{title}</h3>
        {query ? <>
          <p role="status">{matchingNodes.length} 个类型 · {matchingRelations.length} 种关系</p>
          {matchingNodes.length > 0 && nodeList(matchingNodes)}
          {matchingRelations.length > 0 && <ul className="ontology-graph-list">{matchingRelations.map(item => <li key={item.id}>
            <button type="button" onClick={() => chooseRelation(item.id)}><b>{item.name}</b><small>{item.id}</small></button>
          </li>)}</ul>}
          {!matchingNodes.length && !matchingRelations.length && <p>没有找到匹配的对象或关系。</p>}
          <button type="button" className="text-button" onClick={() => updateParams({ graphQ: null })}>清除搜索</button>
        </> : groupEdge ? <>
          <p>{groupEdge.label} · {groupEdge.edges.length} 条类型连接</p>{edgeList(groupEdge.edges, true)}
        </> : selectedEdge || relationDetails ? <>
          {selectedEdge && <p className="ontology-graph-sentence">{name(selectedEdge.source)} → {selectedEdge.label} → {name(selectedEdge.target)}</p>}
          {relationDetails && <>
            <p className="muted">{relationDetails.id}</p>
            <p>{relationDetails.definition}</p>
            {selectedEdge?.specialized && <p>此场景沿用父类的关系声明。</p>}
            <dl className="ontology-graph-facts">
              <dt>声明来源</dt><dd>{relationDetails.from.map(name).join('、')}</dd>
              <dt>允许目标</dt><dd>{relationDetails.to.map(name).join('、')}</dd>
              <dt>数量约束</dt><dd>{relationDetails.count}（整个关系字段）</dd>
              {relationDetails.inverse === '自身' && <><dt>逆关系</dt><dd>同一关系</dd></>}
              {catalog.relations[relationDetails.inverse] && <><dt>逆关系</dt><dd>
                <button type="button" className="text-button" onClick={() => chooseRelation(relationDetails.inverse)}>{catalog.relations[relationDetails.inverse].name}</button>
              </dd></>}
            </dl>
            <button type="button" className="text-button" onClick={() => openDefinition('relations', relationDetails.id)}>查看关系定义 <ArrowUpRight size={14} /></button>
          </>}
          {selectedEdge && <div className="ontology-graph-endpoints">
            <button type="button" onClick={() => chooseNode(selectedEdge.source, true, true)}>定位来源 · {name(selectedEdge.source)}</button>
            <button type="button" onClick={() => chooseNode(selectedEdge.target, true, true)}>定位目标 · {name(selectedEdge.target)}</button>
          </div>}
          {!selectedEdge && edgeList(related)}
        </> : selected ? <>
          <p className="muted">{selected.id} · {name(selected.group)}</p>
          <p>{selected.definition}</p>
          {selected.parent && <p>父类 · {name(selected.parent)}</p>}
          <button type="button" className="text-button" onClick={() => openDefinition('classes', selected.id)}>查看对象定义 <ArrowUpRight size={14} /></button>
          {scene && <button type="button" className="text-button" onClick={() => chooseNode(selected.id, false, true)}>在完整模型中探索</button>}
          {relatedList('指向其他类型', scene ? sceneLinks.filter(edge => edge.source === selected.id) : outgoing)}
          {relatedList('从其他类型指向这里', scene ? sceneLinks.filter(edge => edge.target === selected.id) : incoming)}
          <details>
            <summary>字段与适用规则</summary>
            <ul className="ontology-graph-list">{(catalog.effectiveSlots[selected.id] || []).map(id => {
              const field = catalog.attributes[id] || catalog.relations[id];
              return field && <li key={id}><button type="button" onClick={() => openDefinition(catalog.attributes[id] ? 'attributes' : 'relations', id)}>
                <b>{field.name}</b><small>{catalog.schema.$defs[selected.id]?.required?.includes(id) ? '必填' : '选填'} · {field.count}
                  {field.from.includes(selected.id) ? ' · 直接声明' : ' · 继承字段'}</small>
              </button></li>;
            })}</ul>
            {catalog.rules.filter(rule => rule.subjects.includes(selected.id)).map(rule =>
              <button type="button" className="text-button" key={rule.id} onClick={() => openDefinition('rules', rule.id)}>{rule.name}</button>)}
          </details>
        </> : overview ? <>
          <ul className="ontology-graph-list">{graph.groups.map(group => <li key={group.id}>
            <button type="button" onClick={() => { focusDetail.current = true; choose({ graphView: 'all', graphDomain: group.id }); }}>
              <b>{group.label}</b><small>{group.members.length} 类</small>
            </button>
          </li>)}</ul>
          <details><summary>跨领域连接 · {graph.groupEdges.length}</summary>
            <ul className="ontology-graph-list">{graph.groupEdges.map(edge => <li key={edge.id}>
              <button type="button" onClick={() => { focusDetail.current = true; choose({ graphEdge: edge.id }); }}><b>{name(edge.source)} → {name(edge.target)}</b><small>{edge.label}</small></button>
            </li>)}</ul>
          </details>
        </> : <>
          {scene && <><p>{scene.description}</p>{edgeList(visibleEdges)}</>}
          {nodeList(activeNodes, !!scene)}
        </>}
      </aside>
    </div>
  </div>;
}

