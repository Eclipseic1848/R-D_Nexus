import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import cytoscape from 'cytoscape';
import type { Core, Position, StylesheetJson } from 'cytoscape';
import { LocateFixed, Minus, Plus, RotateCcw } from 'lucide-react';
import './ontology-graph.css';

export type CanvasNode = { id: string; label: string; group?: string; position?: Position };
export type CanvasEdge = {
  id: string; source: string; target: string; kind: 'inheritance' | 'relation'; label: string;
};
type Layout = 'overview' | 'types' | 'focus' | 'scene';
type Props = {
  nodes: readonly CanvasNode[];
  edges: readonly CanvasEdge[];
  layoutKey: string;
  viewportKey?: string;
  layout?: Layout;
  selectedNode?: string;
  selectedEdge?: string;
  selectedNodes?: readonly string[];
  selectedEdges?: readonly string[];
  onNode: (id: string) => void;
  onEdge: (id: string) => void;
};

function positions(nodes: readonly CanvasNode[], width: number, layout?: Layout, focus?: string): Map<string, Position> {
  if (layout === 'overview') {
    const compact = width < 500;
    const columns = compact ? 3 : 4;
    return new Map(nodes.map((node, index) => [node.id, {
      x: index % columns * (compact ? 165 : 220), y: Math.floor(index / columns) * (compact ? 84 : 154),
    }]));
  }
  if (layout === 'focus' && focus) {
    const other = nodes.filter(node => node.id !== focus);
    const result = new Map([[focus, { x: 0, y: 0 }]]);
    other.forEach((node, index) => {
      const ring = Math.floor(index / 7);
      const segment = index % 7;
      const angle = segment * 2 * Math.PI / Math.min(7, other.length - ring * 7) - Math.PI / 2;
      const radius = 190 + ring * 160;
      result.set(node.id, { x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
    });
    return result;
  }
  const groups = new Map<string, CanvasNode[]>();
  for (const node of nodes) {
    const group = node.group ?? '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(node);
  }
  const result = new Map<string, Position>();
  let left = 0, top = 0, nextRow = 0;
  let column = 0;
  for (const members of groups.values()) {
    members.forEach((node, index) => result.set(node.id, node.position ?? {
      x: left + index % 3 * 164, y: top + Math.floor(index / 3) * 77,
    }));
    nextRow = Math.max(nextRow, top + Math.ceil(members.length / 3) * 77 + 88);
    left += 520;
    if (++column % 3 === 0) {
      left = 0;
      top = nextRow;
    }
  }
  return result;
}

const style: StylesheetJson = [
  { selector: 'node', style: {
    shape: 'round-rectangle', width: 127, height: 38, label: 'data(label)', color: '#243852',
    'background-color': '#ffffff', 'border-color': '#a3b8d5', 'border-width': 1.25,
    'font-family': '"Microsoft YaHei", "PingFang SC", sans-serif', 'font-size': 14, 'font-weight': 'bold',
    'text-valign': 'center', 'text-halign': 'center', 'text-wrap': 'wrap', 'text-overflow-wrap': 'anywhere',
    'text-max-width': '112px', 'min-zoomed-font-size': 8,
  } },
  { selector: 'node.overview-node', style: {
    width: 150, height: 50, 'text-max-width': '134px', 'border-color': '#789aca', 'min-zoomed-font-size': 5,
  } },
  { selector: 'node.scene-node', style: {
    width: 152, height: 55, 'font-size': 21, 'text-max-width': '140px',
  } },
  { selector: 'edge', style: {
    'curve-style': 'bezier', 'line-color': '#8a9db8', 'target-arrow-color': '#7288a6',
    'target-arrow-shape': 'triangle', width: 1.25, label: 'data(label)', color: '#3e5674',
    'font-family': '"Microsoft YaHei", "PingFang SC", sans-serif', 'font-size': 11,
    'text-rotation': 'autorotate', 'text-background-color': '#f7faff', 'text-background-opacity': 1,
    'text-background-padding': '2px', 'min-zoomed-font-size': 12,
  } },
  { selector: 'edge.inheritance', style: {
    'target-arrow-fill': 'hollow', 'line-style': 'dashed', 'line-dash-pattern': [5, 4],
  } },
  { selector: 'edge.self-loop', style: {
    'loop-direction': '0deg', 'loop-sweep': '-75deg', 'control-point-step-size': 48,
  } },
  { selector: 'edge.overview-edge', style: { opacity: 0.7 } },
  { selector: '.muted-element', style: { opacity: 0.22 } },
  { selector: 'node.active-element', style: {
    'background-color': '#eaf2ff', 'border-color': '#275cb2', 'border-width': 2, 'min-zoomed-font-size': 5,
  } },
  { selector: 'edge.active-element', style: {
    width: 2, 'line-color': '#275cb2', 'target-arrow-color': '#275cb2', opacity: 1, 'min-zoomed-font-size': 7,
  } },
  { selector: '.active-element, .hover-element', style: { 'z-index': 3 } },
  { selector: 'edge.hover-element', style: {
    width: 2, 'line-color': '#275cb2', 'target-arrow-color': '#275cb2', opacity: 1, 'min-zoomed-font-size': 4,
  } },
  { selector: 'node.hover-element', style: { 'border-color': '#275cb2', 'border-width': 2, 'min-zoomed-font-size': 4 } },
];

const canvasPadding = 34;
type Viewport = { key: string; layout: string; pan: Position; zoom: number; points: Map<string, Position> };
let previousViewport: Viewport | undefined;

function openPosition(preferred: Position, occupied: Position[]): Position {
  let y = preferred.y;
  while (occupied.some(point => Math.abs(point.x - preferred.x) < 138 && Math.abs(point.y - y) < 54)) y += 60;
  return { x: preferred.x, y };
}

export default function OntologyGraphCanvas({
  nodes, edges, layoutKey, viewportKey = layoutKey, layout, selectedNode, selectedEdge,
  selectedNodes, selectedEdges, onNode, onEdge,
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const graph = useRef<Core | null>(null);
  const activeView = useRef({ key: viewportKey, layout: '' });
  const manualViewport = useRef(false);
  const points = useRef(new Map<string, Position>());
  const onSelectNode = useEffectEvent(onNode);
  const onSelectEdge = useEffectEvent(onEdge);

  useLayoutEffect(() => {
    const container = viewport.current!;
    const cy = cytoscape({
      container, style, layout: { name: 'preset' }, minZoom: 0.07, maxZoom: 2.8,
      boxSelectionEnabled: false, autounselectify: true, hideEdgesOnViewport: true,
    });
    graph.current = cy;
    cy.on('tap', 'node', ({ target }) => onSelectNode(target.id()));
    cy.on('tap', 'edge', ({ target }) => onSelectEdge(target.id()));
    cy.on('mouseover', 'node, edge', ({ target }) => { target.addClass('hover-element'); container.style.cursor = 'pointer'; });
    cy.on('mouseout', 'node, edge', ({ target }) => { target.removeClass('hover-element'); container.style.cursor = ''; });
    cy.on('dragpan scrollzoom pinchzoom', () => { manualViewport.current = true; });
    let width = cy.width(), height = cy.height();
    const resize = new ResizeObserver(() => {
      cy.resize();
      const nextWidth = cy.width(), nextHeight = cy.height();
      if (nextWidth === width && nextHeight === height) return;
      if (manualViewport.current) cy.panBy({ x: (nextWidth - width) / 2, y: (nextHeight - height) / 2 });
      else if (cy.nodes().nonempty()) cy.fit(undefined, canvasPadding);
      width = nextWidth;
      height = nextHeight;
    });
    resize.observe(container);
    return () => {
      cy.nodes().forEach(node => { points.current.set(node.id(), node.position()); });
      previousViewport = { ...activeView.current, zoom: cy.zoom(), pan: cy.pan(), points: new Map(points.current) };
      resize.disconnect();
      cy.destroy();
      graph.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const cy = graph.current!;
    const current = activeView.current;
    const changed = current.layout !== layoutKey;
    const saved = changed && previousViewport?.key === viewportKey && previousViewport.layout === layoutKey
      ? previousViewport : undefined;
    if (changed) points.current = new Map(saved?.points);
    const next = positions(nodes, cy.width(), layout, selectedNode);
    const wanted = new Set([...nodes.map(node => node.id), ...edges.map(edge => edge.id)]);
    const previouslyEmpty = cy.nodes().empty();
    cy.batch(() => {
      cy.elements().filter(element => !wanted.has(element.id())).forEach(element => {
        if (element.isNode() && !changed) points.current.set(element.id(), element.position());
        element.remove();
      });
      const occupied = cy.nodes().map(node => node.position());
      for (const { id, label } of nodes) {
        if (cy.getElementById(id).empty()) {
          const preferred = points.current.get(id) ?? next.get(id)!;
          const point = !changed && layout === 'focus' ? openPosition(preferred, occupied) : preferred;
          cy.add({ group: 'nodes', data: { id, label }, position: point,
            classes: layout === 'overview' ? 'overview-node' : layout === 'scene' ? 'scene-node' : '' });
          occupied.push(point);
        } else if (changed) cy.getElementById(id).position(points.current.get(id) ?? next.get(id)!);
      }
      cy.add(edges.filter(edge => cy.getElementById(edge.id).empty())
        .map(edge => ({ group: 'edges', data: edge,
          classes: [layout === 'overview' ? 'overview-edge' : edge.kind, edge.source === edge.target ? 'self-loop' : '']
            .filter(Boolean).join(' ') })));
    });
    if (changed || previouslyEmpty) {
      manualViewport.current = Boolean(saved);
      if (saved) { cy.zoom(saved.zoom); cy.pan(saved.pan); }
      else if (nodes.length) cy.fit(undefined, canvasPadding);
    }
    activeView.current = { key: viewportKey, layout: layoutKey };
  }, [nodes, edges, layoutKey, layout, viewportKey, selectedNode]);

  useLayoutEffect(() => {
    const cy = graph.current!;
    const selected = cy.getElementById(selectedNode || selectedEdge || '');
    if (selected.empty()) return;
    const { x1, x2, y1, y2 } = selected.renderedBoundingBox();
    if (x2 < 0 || y2 < 0 || x1 > cy.width() || y1 > cy.height()) cy.center(selected);
  }, [selectedNode, selectedEdge]);

  useLayoutEffect(() => {
    const cy = graph.current!;
    const activeNodes = new Set(selectedNodes ?? []);
    const activeEdges = new Set(selectedEdges ?? []);
    if (selectedNode) activeNodes.add(selectedNode);
    if (selectedEdge) activeEdges.add(selectedEdge);
    cy.batch(() => {
      cy.elements().removeClass('active-element muted-element');
      const related = cy.collection();
      for (const id of activeNodes) {
        const node = cy.getElementById(id);
        related.merge(node);
        if (id === selectedNode) related.merge(node.closedNeighborhood());
        node.addClass('active-element');
      }
      for (const id of activeEdges) {
        const edge = cy.getElementById(id);
        related.merge(edge).merge(edge.connectedNodes().addClass('active-element'));
        edge.addClass('active-element');
      }
      if (related.nonempty()) cy.elements().difference(related).addClass('muted-element');
    });
  }, [nodes, edges, layoutKey, selectedNode, selectedEdge, selectedNodes, selectedEdges]);

  function zoom(multiplier: number) {
    const cy = graph.current;
    manualViewport.current = true;
    cy?.zoom({ level: cy.zoom() * multiplier, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  }
  function move(event: KeyboardEvent) {
    const shift = { ArrowLeft: { x: 55, y: 0 }, ArrowRight: { x: -55, y: 0 },
      ArrowUp: { x: 0, y: 55 }, ArrowDown: { x: 0, y: -55 } }[event.key];
    if (shift) {
      event.preventDefault();
      manualViewport.current = true;
      graph.current?.panBy(shift);
    }
  }
  function fit() {
    manualViewport.current = false;
    graph.current?.fit(undefined, canvasPadding);
  }
  function reset() {
    const cy = graph.current;
    if (!cy) return;
    points.current = positions(nodes, cy.width(), layout, selectedNode);
    cy.batch(() => { cy.nodes().forEach(node => { node.position(points.current.get(node.id())!); }); });
    fit();
  }

  return <div className="ontology-graph-canvas">
    <div className="ontology-graph-viewport" ref={viewport} tabIndex={0} role="region"
      aria-label="模型画布，可用方向键平移" onKeyDown={move} />
    <div className="ontology-graph-controls" role="group" aria-label="画布操作">
      <button type="button" title="放大" aria-label="放大" onClick={() => zoom(1.25)}><Plus size={17} aria-hidden="true" /></button>
      <button type="button" title="缩小" aria-label="缩小" onClick={() => zoom(0.8)}><Minus size={17} aria-hidden="true" /></button>
      <button type="button" title="适应画布" aria-label="适应画布" onClick={fit}>
        <LocateFixed size={17} aria-hidden="true" />
      </button>
      <button type="button" title="还原画布" aria-label="还原画布" onClick={reset}><RotateCcw size={17} aria-hidden="true" /></button>
    </div>
  </div>;
}
