import { lazy, Suspense, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, List, Search, X } from 'lucide-react';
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

const views = [['all', '全部类型'], ['overview', '领域总览'], ['scene', '业务场景']] as const;
const OntologyGraphCanvas = lazy(() => import('./OntologyGraphCanvas.tsx'));
let definitionReturn = '';

function matches(query: string, ...parts: string[]) {
  return parts.some(part => part.normalize('NFKC').toLowerCase().includes(query));
}

function SheetTabs({ items, name, active, id, select }: {
  items: { id: string; label: string }[]; name: string; active: string; id: string; select: (itemId: string) => void;
}) {
  const navigation = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [scroll, setScroll] = useState({ overflow: false, left: false, right: false });

  function measure() {
    const container = strip.current, wrapper = navigation.current;
    if (!container || !wrapper) return;
    const next = {
      overflow: container.scrollWidth > wrapper.clientWidth + 1,
      left: container.scrollLeft > 1,
      right: container.scrollLeft + container.clientWidth < container.scrollWidth - 1,
    };
    setScroll(current => current.overflow === next.overflow && current.left === next.left && current.right === next.right
      ? current : next);
  }

  function reveal(tab: HTMLElement) {
    const container = strip.current;
    if (!container) return;
    const visible = container.getBoundingClientRect();
    const item = tab.getBoundingClientRect();
    if (item.left < visible.left) container.scrollLeft += item.left - visible.left;
    else if (item.right > visible.right) container.scrollLeft += item.right - visible.right;
  }

  useLayoutEffect(() => {
    const container = strip.current;
    if (!container) return;
    const revealActive = () => {
      const tab = container.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab) reveal(tab);
      measure();
    };
    revealActive();
    const observer = new ResizeObserver(revealActive);
    observer.observe(container);
    return () => observer.disconnect();
  }, [active]);

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus({ preventScroll: true });
  }

  function scrollTabs(direction: number) {
    const container = strip.current;
    if (container) container.scrollBy({ left: direction * Math.max(120, container.clientWidth * .75) });
  }

  return <div ref={navigation} className="ontology-graph-sheet-navigation">
    {scroll.overflow && <button type="button" className="ontology-graph-sheet-arrow" aria-label="向左滚动标签" aria-controls={id + '-tabs'}
      disabled={!scroll.left} onClick={() => scrollTabs(-1)}><ChevronLeft size={15} aria-hidden="true" /></button>}
    <div ref={strip} id={id + '-tabs'} className="ontology-graph-sheet-tabs" role="tablist" aria-label={name} onScroll={measure}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}>
      {items.map((item, index) => <button key={item.id} id={id + '-' + item.id} type="button" role="tab"
        aria-controls={id} aria-selected={active === item.id} tabIndex={(focused ?? active) === item.id ? 0 : -1}
        onFocus={event => { setFocused(item.id); reveal(event.currentTarget); }}
        onKeyDown={event => moveFocus(event, index)} onClick={() => { if (active !== item.id) select(item.id); }}>
        {item.label}
      </button>)}
    </div>
    {scroll.overflow && <button type="button" className="ontology-graph-sheet-arrow" aria-label="向右滚动标签" aria-controls={id + '-tabs'}
      disabled={!scroll.right} onClick={() => scrollTabs(1)}><ChevronRight size={15} aria-hidden="true" /></button>}
  </div>;
}

export default function OntologyGraph({ catalog, params, updateParams, navigate }: Props) {
  const graph = useMemo(() => buildOntologyGraph(catalog), [catalog]);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);
  const graphPanelId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [inspected, setInspected] = useState<GraphNode | null>(null);
  const [directory, setDirectory] = useState<{ url: string; open: boolean }>();
  const view = params.get('graphView') || 'all';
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
    if (inspected && !dialog.current?.open) dialog.current?.showModal();
  }, [inspected]);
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
  const nodes = activeNodes.map(node => ({ ...node, groupLabel: name(node.group), position: scenePositions.get(node.id) }));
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
  const sheetItems = scene ? graph.scenes.map(({ id, name: label }) => ({ id, label }))
    : view === 'all' ? [{ id: '', label: '全部领域' }, ...graph.groups] : undefined;
  const activeSheet = scene?.id || domain?.id || '';
  const showDirectory = directory?.url === currentUrl ? directory.open : Boolean(query || groupEdge || selectedEdge || relationDetails || selected);
  return <div className="ontology-graph-page">
    <div className="ontology-graph-toolbar">
      <div className="ontology-graph-views" role="group" aria-label="模型图视图">
        {views.map(([key, text]) => <button type="button" key={key} aria-pressed={view === key || focus && key === 'all'}
          onClick={() => chooseView(key)}>{text}</button>)}
      </div>
      <label className="search-input"><Search size={16} aria-hidden="true" />
        <input aria-label="搜索模型图" type="search" placeholder="搜索对象或关系" value={search}
          onChange={event => updateParams({ graphQ: event.target.value || null })} />
      </label>
      <button type="button" aria-expanded={showDirectory} aria-controls={graphPanelId + '-directory'}
        onClick={() => setDirectory({ url: currentUrl, open: !showDirectory })}><List size={16} aria-hidden="true" />图谱目录</button>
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
      </div>}
    </div>
    <div className={'ontology-graph-workspace' + (showDirectory ? ' with-directory' : '')}>
      <div className="ontology-graph-figure">
        <div className="ontology-graph-figure-content" role={sheetItems ? 'tabpanel' : undefined}
          id={sheetItems ? graphPanelId : undefined} aria-labelledby={sheetItems ? graphPanelId + '-' + activeSheet : undefined}>
          {overview ? <OntologyGraphOverview groups={graph.groups} edges={graph.groupEdges} selectedEdge={edgeId}
            onNode={id => choose({ graphView: 'all', graphDomain: id, graphQ: null })}
            onEdge={id => choose({ graphEdge: id, graphQ: null })} />
            : <Suspense fallback={<div className="ontology-graph-viewport ontology-graph-loading" role="status">正在打开关系图…</div>}>
              <OntologyGraphCanvas nodes={nodes} edges={visibleEdges}
                selectedNode={selected?.id} selectedEdge={edgeId} selectedEdges={related.map(edge => edge.id)}
                selectedNodes={related.flatMap(edge => [edge.source, edge.target])}
                layout={scene ? 'scene' : focus ? 'focus' : 'types'}
                layoutKey={[catalog.sourceVersion, scene?.id || domain?.id || view].join('/')}
                viewportKey={currentUrl} onNode={id => setInspected(graph.byId.get(id) || null)}
                onEdge={id => {
                  const edge = visibleEdges.find(item => item.id === id);
                  if (edge) chooseEdge(edge);
                }} />
            </Suspense>}
          <div className="ontology-graph-legend">
            <span className="ontology-graph-gestures">滚轮缩放 · 拖动画布 · {overview ? '悬停查看领域关联' : '悬停查看关联'}</span>
            <span className="ontology-graph-gestures-touch">双指缩放 · 单指平移 · {overview ? '点按打开领域' : '点按查看对象'}</span>
            {overview ? <span><i />跨领域关系</span>
              : <><span><i className="inheritance" />继承 · 是一种</span><span><i />对象关系 · 来源指向目标</span></>}
            {focus && <button type="button" className="text-button" onClick={() => chooseView('all')}>查看完整模型</button>}
          </div>
        </div>
        {sheetItems && <SheetTabs key={scene ? 'scene' : 'domain'} items={sheetItems} name={scene ? '业务场景' : '筛选模型图领域'} active={activeSheet}
          id={graphPanelId} select={id => choose(scene ? { graphScene: id, graphQ: null }
            : { graphDomain: id || null, graphQ: null })} />}
      </div>
      <aside className="ontology-graph-detail" id={graphPanelId + '-directory'} aria-label="图中对象与关系" hidden={!showDirectory}>
        <h3 ref={heading} tabIndex={-1}>{title}</h3>
        {!showDirectory ? null : query ? <>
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
    <dialog ref={dialog} className="dialog ontology-object-dialog" aria-label="对象详情"
      onClose={() => setInspected(null)}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dialog.current?.close(); }
      }}>
      {inspected && <>
        <header><div><h2>{inspected.label}</h2><small>{inspected.id}</small></div>
          <button type="button" className="icon-button" aria-label="关闭对象详情" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <dl className="dialog-content">
          <dt>所属领域</dt><dd>{name(inspected.group)}</dd>
          <dt>对象定义</dt><dd>{inspected.definition}</dd>
          <dt>直接对象关系</dt><dd>入向 {graph.incoming.get(inspected.id)?.filter(edge => edge.kind === 'relation').length} 条
            {' · '}出向 {graph.outgoing.get(inspected.id)?.filter(edge => edge.kind === 'relation').length} 条</dd>
        </dl>
      </>}
    </dialog>
  </div>;
}

