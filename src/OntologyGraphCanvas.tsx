import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import OntologyGraphControls from './OntologyGraphControls.tsx';
import './ontology-graph.css';

type Point = { x: number; y: number };
type Layout = 'overview' | 'types' | 'focus' | 'scene';
export type CanvasNode = { id: string; label: string; group?: string; position?: Point };
export type CanvasEdge = {
  id: string; source: string; target: string; kind: 'inheritance' | 'relation'; label: string; relation?: string;
};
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
type View = { pan: Point; zoom: number };
type Snapshot = { key: string; layout: string; view: View; points: Map<string, Point> };
type Drag = { id: number; node?: string; start: Point };
const initialSize = { x: 760, y: 420 };
const origin: View = { pan: { x: 0, y: 0 }, zoom: 1 };
const keyMoves: Record<string, Point> = {
  ArrowLeft: { x: 55, y: 0 }, ArrowRight: { x: -55, y: 0 },
  ArrowUp: { x: 0, y: 55 }, ArrowDown: { x: 0, y: -55 },
};
let previousViewport: Snapshot | undefined;

function positions(nodes: readonly CanvasNode[], layout?: Layout, focus?: string) {
  const result = new Map<string, Point>();
  if (layout === 'focus' && focus) {
    const others = nodes.filter(node => node.id !== focus);
    result.set(focus, { x: 0, y: 0 });
    others.forEach((node, i) => {
      const ring = Math.floor(i / 7);
      const angle = i % 7 * 2 * Math.PI / Math.min(7, others.length - ring * 7) - Math.PI / 2;
      const radius = 190 + ring * 160;
      result.set(node.id, { x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
    });
    return result;
  }

  const groups = new Map<string, CanvasNode[]>();
  for (const node of nodes) {
    const group = node.group ?? '';
    const members = groups.get(group) ?? [];
    members.push(node);
    groups.set(group, members);
  }
  let left = 0, top = 0, nextRow = 0, column = 0;
  for (const members of groups.values()) {
    members.forEach((node, i) => result.set(node.id, node.position ?? {
      x: left + i % 3 * 164, y: top + Math.floor(i / 3) * 77,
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

function openPosition(preferred: Point, occupied: Point[]) {
  let y = preferred.y;
  while (occupied.some(point => Math.abs(point.x - preferred.x) < 138 && Math.abs(point.y - y) < 54)) y += 60;
  return { x: preferred.x, y };
}

function nodeSize(layout?: Layout) {
  return layout === 'scene' ? { width: 152, height: 55, font: 21 } : { width: 127, height: 38, font: 14 };
}

const zoomLevel = (value: number) => Math.max(0.07, Math.min(2.8, value));

function fitted(points: Map<string, Point>, edges: readonly CanvasEdge[], size: Point, layout?: Layout): View {
  const list = [...points.values()];
  if (!list.length) return origin;
  const { width, height } = nodeSize(layout);
  const xs = list.map(point => point.x), ys = list.map(point => point.y);
  const xMin = Math.min(...xs) - width / 2, yMin = Math.min(...ys) - height / 2;
  const yMax = Math.max(...ys) + height / 2;
  let xMax = Math.max(...xs) + width / 2;
  const loopCounts = new Map<string, number>();
  for (const { source, target } of edges) {
    if (source !== target || !points.has(source)) continue;
    const count = loopCounts.get(source) ?? 0;
    xMax = Math.max(xMax, points.get(source)!.x + width / 2 + (43 + count * 16) * .75);
    loopCounts.set(source, count + 1);
  }
  const zoom = zoomLevel(Math.min((size.x - 68) / (xMax - xMin), (size.y - 68) / (yMax - yMin)));
  return { zoom, pan: { x: -(xMax + xMin) * zoom / 2, y: -(yMax + yMin) * zoom / 2 } };
}

function border(from: Point, toward: Point, width: number, height: number) {
  const dx = toward.x - from.x, dy = toward.y - from.y;
  if (!dx && !dy) return from;
  const factor = Math.min(width / 2 / Math.abs(dx), height / 2 / Math.abs(dy));
  return { x: from.x + dx * factor, y: from.y + dy * factor };
}

function edgeGeometry(a: Point, b: Point, index: number, count: number, reversed: boolean, width: number, height: number) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!length) {
    const right = a.x + width / 2, reach = 43 + index * 16, spread = height / 4;
    return {
      path: `M${right} ${a.y - spread} C${right + reach} ${a.y - height} ${right + reach} ${a.y + height} ${right} ${a.y + spread}`,
      label: { x: right + reach * .75, y: a.y },
      angle: 0,
    };
  }
  const bend = (index - (count - 1) / 2) * 36 * (reversed ? -1 : 1);
  const middle = {
    x: (a.x + b.x) / 2 + bend * (a.y - b.y) / length,
    y: (a.y + b.y) / 2 + bend * (b.x - a.x) / length,
  };
  const from = border(a, middle, width, height), to = border(b, middle, width, height);
  const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
  return {
    path: `M${from.x} ${from.y} Q${middle.x} ${middle.y} ${to.x} ${to.y}`,
    label: { x: (from.x + middle.x * 2 + to.x) / 4, y: (from.y + middle.y * 2 + to.y) / 4 },
    angle: angle > 90 ? angle - 180 : angle < -90 ? angle + 180 : angle,
  };
}

function textRows(label: string, max: number) {
  return label.split('\n').flatMap(line => {
    const chars = Array.from(line);
    if (chars.length <= max) return [line];
    return [chars.slice(0, max).join(''), chars.slice(max, max * 2).join('') + (chars.length > max * 2 ? '…' : '')];
  });
}

const diagramStyle = `
.ontology-detail-node { cursor: grab; }
.ontology-detail-node:hover > rect, .ontology-detail-node.is-selected > rect { fill: #eaf2ff; stroke: #275cb2; stroke-width: 2; }
.ontology-detail-edge { cursor: pointer; }
.ontology-detail-edge:hover > .ontology-detail-line, .ontology-detail-edge.is-selected > .ontology-detail-line { stroke: #275cb2; stroke-width: 2; marker-end: var(--ontology-active-arrow); }
.ontology-detail-edge-label, .ontology-detail-node-label { visibility: hidden; pointer-events: none; }
.ontology-detail-node-labels .ontology-detail-node-label,
.ontology-detail-active-node-labels .is-selected > .ontology-detail-node-label,
.ontology-detail-hover-node-labels .ontology-detail-node:hover > .ontology-detail-node-label,
.ontology-detail-edge-labels .ontology-detail-edge-label,
.ontology-detail-active-edge-labels .is-selected > .ontology-detail-edge-label,
.ontology-detail-hover-edge-labels .ontology-detail-edge:hover > .ontology-detail-edge-label { visibility: visible; }
.ontology-detail-muted { opacity: .22; }
.ontology-detail-muted:hover { opacity: 1; }
`;

const GraphMarks = memo(function GraphMarks({ nodes, edges, points, layout, selectedNode, selectedEdge, selectedNodes,
  selectedEdges, onNode, onEdge }: Omit<Props, 'layoutKey' | 'viewportKey'> & { points: Map<string, Point> }) {
  const marker = useId();
  const { width, height, font } = nodeSize(layout);
  const indexed = useMemo(() => {
    const byPair = new Map<string, CanvasEdge[]>();
    for (const edge of edges) {
      const [a, b] = edge.source < edge.target ? [edge.source, edge.target] : [edge.target, edge.source];
      const key = JSON.stringify([a, b]);
      const group = byPair.get(key) ?? [];
      group.push(edge);
      byPair.set(key, group);
    }
    return Array.from(byPair.values());
  }, [edges]);
  const activeNodes = new Set(selectedNodes);
  const activeEdges = new Set(selectedEdges);
  if (selectedNode) activeNodes.add(selectedNode);
  if (selectedEdge) activeEdges.add(selectedEdge);
  const hasSelection = nodes.some(node => activeNodes.has(node.id)) || edges.some(edge => activeEdges.has(edge.id));
  const relatedNodes = new Set(activeNodes);
  for (const edge of edges) {
    if (activeEdges.has(edge.id) || edge.source === selectedNode || edge.target === selectedNode) {
      relatedNodes.add(edge.source);
      relatedNodes.add(edge.target);
    }
  }
  const stroke = (inheritance: boolean, active: boolean) => `url(#${marker}-${inheritance ? 'inheritance' : 'relation'}-${active ? 'active' : 'normal'})`;
  return <>
    <defs>
      {[false, true].flatMap(inheritance => [false, true].map(active => {
        const color = active ? '#275cb2' : '#7288a6';
        const id = `${marker}-${inheritance ? 'inheritance' : 'relation'}-${active ? 'active' : 'normal'}`;
        return <marker key={id} id={id} viewBox="0 0 9 9" refX="8" refY="4.5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M1 .75L8 4.5L1 8.25Z" stroke={color} fill={inheritance ? '#f7faff' : color} />
        </marker>;
      }))}
    </defs>
    {indexed.flatMap(group => group.map((edge, index) => {
      const a = points.get(edge.source), b = points.get(edge.target);
      if (!a || !b) return null;
      if (edge.source !== edge.target && Math.abs(a.x - b.x) < width && Math.abs(a.y - b.y) < height) return null;
      const { path, label, angle } = edgeGeometry(a, b, index, group.length, edge.source > edge.target, width, height);
      const active = activeEdges.has(edge.id), inheritance = edge.kind === 'inheritance';
      const muted = hasSelection && !active && edge.source !== selectedNode && edge.target !== selectedNode;
      return <g key={edge.id} className={`ontology-detail-edge${active ? ' is-selected' : ''}${muted ? ' ontology-detail-muted' : ''}`}
        data-graph-edge={edge.id} data-edge-kind={edge.kind} data-edge-relation={edge.relation}
        style={{ '--ontology-active-arrow': stroke(inheritance, true) } as CSSProperties}
        data-edge-source={edge.source} data-edge-target={edge.target} onClick={() => onEdge(edge.id)}>
        <title>{edge.label}</title>
        <path d={path} fill="none" stroke="transparent" strokeWidth="7" vectorEffect="non-scaling-stroke" pointerEvents="stroke" />
        <path d={path} fill="none" className="ontology-detail-line" stroke={active ? '#275cb2' : '#8a9db8'} strokeWidth="1.2"
          strokeDasharray={inheritance ? '5 4' : undefined} markerEnd={stroke(inheritance, active)} pointerEvents="none"/>
        <text x={label.x} y={label.y} textAnchor="middle" className="ontology-detail-edge-label" fontSize="11"
          transform={`rotate(${angle} ${label.x} ${label.y})`}
          fill="#244472" stroke="#f7faff" strokeWidth="4" paintOrder="stroke">{edge.label}</text>
      </g>;
    }))}
    {nodes.map(node => {
      const point = points.get(node.id);
      if (!point) return null;
      const active = activeNodes.has(node.id);
      const muted = hasSelection && !relatedNodes.has(node.id);
      const rows = textRows(node.label, layout === 'scene' ? 7 : 8);
      return <g key={node.id} data-graph-node={node.id} data-node-label={node.label}
        className={`ontology-detail-node${active ? ' is-selected' : ''}${muted ? ' ontology-detail-muted' : ''}`}
        transform={`translate(${point.x} ${point.y})`} onClick={() => onNode(node.id)}>
        <title>{node.label}</title>
        <rect x={-width / 2} y={-height / 2} width={width} height={height} rx="7" fill="#fff" stroke="#a3b8d5" strokeWidth="1.25" />
        <text textAnchor="middle" className="ontology-detail-node-label" fill="#243852" fontSize={font} fontWeight="700" dominantBaseline="central">
          {rows.map((row, index) => <tspan key={index} x="0" y={(index - (rows.length - 1) / 2) * font}>{row}</tspan>)}
        </text>
      </g>;
    })}
  </>;
});

function samePoints(a: Map<string, Point>, b: Map<string, Point>) {
  return a.size === b.size && [...a].every(([id, point]) => b.get(id) === point);
}

export default function OntologyGraphCanvas({ nodes, edges, layoutKey, viewportKey = layoutKey, layout,
  selectedNode, selectedEdge, selectedNodes, selectedEdges, onNode, onEdge }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState(initialSize);
  const [view, setView] = useState(origin);
  const [points, setPoints] = useState(() => positions(nodes, layout, selectedNode));
  const pointsRef = useRef(points);
  const viewRef = useRef(view);
  const remembered = useRef(new Map<string, Point>());
  const active = useRef({ key: viewportKey, layout: '' });
  const manual = useRef(false);
  const pointer = useRef(new Map<number, Point>());
  const drag = useRef<Drag | null>(null);
  const moved = useRef(false);

  function updateView(next: View) {
    viewRef.current = next;
    setView(next);
  }
  function updatePoints(next: Map<string, Point>) {
    if (samePoints(pointsRef.current, next)) return;
    pointsRef.current = next;
    setPoints(next);
  }
  function zoomAt(ratio: number, before: Point = { x: 0, y: 0 }, after = before) {
    const { zoom, pan } = viewRef.current;
    const next = zoomLevel(zoom * ratio);
    manual.current = true;
    updateView({ zoom: next, pan: { x: after.x - (before.x - pan.x) * next / zoom, y: after.y - (before.y - pan.y) * next / zoom } });
  }

  useLayoutEffect(() => {
    const element = svg.current!;
    const resize = () => {
      const { width: x, height: y } = element.getBoundingClientRect();
      if (x > 0 && y > 0) setSize(old => x === old.x && y === old.y ? old : { x, y });
    };
    const ro = new ResizeObserver(resize);
    ro.observe(element);
    resize();
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const { left, top, width, height } = element.getBoundingClientRect();
      zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 });
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      previousViewport = { ...active.current, view: viewRef.current, points: new Map([...remembered.current, ...pointsRef.current]) };
      ro.disconnect();
      element.removeEventListener('wheel', wheel);
    };
  }, []);

  useLayoutEffect(() => {
    const changed = active.current.layout !== layoutKey;
    const snapshot = changed && previousViewport?.key === viewportKey && previousViewport.layout === layoutKey ? previousViewport : undefined;
    const next = new Map<string, Point>();
    const defaults = positions(nodes, layout, selectedNode);
    if (changed) remembered.current = new Map(snapshot?.points);
    else {
      for (const node of nodes) {
        const point = pointsRef.current.get(node.id);
        if (point) next.set(node.id, point);
      }
      for (const [id, point] of pointsRef.current) remembered.current.set(id, point);
    }
    const occupied = [...next.values()];
    for (const [id, value] of defaults) if (!next.has(id)) {
      const preferred = remembered.current.get(id) ?? value;
      const point = !changed && layout === 'focus' ? openPosition(preferred, occupied) : preferred;
      next.set(id, point);
      occupied.push(point);
    }
    updatePoints(next);
    if (changed) {
      manual.current = !!snapshot;
      updateView(snapshot?.view ?? fitted(next, edges, size, layout));
    }
    active.current = { key: viewportKey, layout: layoutKey };
  }, [nodes, layoutKey, viewportKey, layout, selectedNode, size]);

  useLayoutEffect(() => {
    if (!manual.current) updateView(fitted(pointsRef.current, edges, size, layout));
  }, [size, layout]);

  useLayoutEffect(() => {
    const edge = edges.find(edge => edge.id === selectedEdge);
    const a = pointsRef.current.get(selectedNode || edge?.source || '');
    const b = edge && pointsRef.current.get(edge.target);
    if (!a) return;
    const selected = !selectedNode && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a;
    const { zoom, pan } = viewRef.current;
    const x = size.x / 2 + pan.x + selected.x * zoom, y = size.y / 2 + pan.y + selected.y * zoom;
    if (x < 0 || x > size.x || y < 0 || y > size.y) {
      updateView({ zoom, pan: { x: -selected.x * zoom, y: -selected.y * zoom } });
    }
  }, [selectedNode, selectedEdge]);

  function fit() {
    manual.current = false;
    updateView(fitted(pointsRef.current, edges, size, layout));
  }
  function reset() {
    const next = positions(nodes, layout, selectedNode);
    remembered.current.clear();
    updatePoints(next);
    fit();
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const { pointerId, clientX: x, clientY: y, target } = event;
    const pos = { x, y };
    pointer.current.set(pointerId, pos);
    if (pointer.current.size > 1) {
      moved.current = true;
      drag.current = null;
      for (const id of pointer.current.keys()) event.currentTarget.setPointerCapture(id);
      return;
    }
    moved.current = false;
    const node = (target as Element).closest('[data-graph-node]')?.getAttribute('data-graph-node') ?? undefined;
    drag.current = { id: pointerId, node, start: pos };
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const { pointerId, clientX: x, clientY: y, currentTarget } = event;
    const last = pointer.current.get(pointerId);
    if (!last) return;
    const next = { x, y };
    pointer.current.set(pointerId, next);
    if (pointer.current.size > 1) {
      const firstTwo = Array.from(pointer.current.keys()).slice(0, 2);
      if (!firstTwo.includes(pointerId)) return;
      const other = pointer.current.get(firstTwo.find(id => id !== pointerId)!)!;
      const before = Math.hypot(last.x - other.x, last.y - other.y);
      const after = Math.hypot(x - other.x, y - other.y);
      if (!before) return;
      const box = currentTarget.getBoundingClientRect();
      const center = (a: Point) => ({ x: (a.x + other.x - box.width) / 2 - box.left, y: (a.y + other.y - box.height) / 2 - box.top });
      zoomAt(after / before, center(last), center(next));
      return;
    }
    if (drag.current?.id !== pointerId) return;
    const initial = drag.current.start;
    if (!moved.current && Math.hypot(x - initial.x, y - initial.y) < 4) return;
    if (!moved.current) currentTarget.setPointerCapture(pointerId);
    const step = moved.current ? last : initial;
    moved.current = true;
    const dx = x - step.x, dy = y - step.y;
    const { node } = drag.current;
    const { zoom, pan } = viewRef.current;
    if (node && pointsRef.current.has(node)) {
      const point = pointsRef.current.get(node)!;
      const next = new Map(pointsRef.current);
      next.set(node, { x: point.x + dx / zoom, y: point.y + dy / zoom });
      updatePoints(next);
    } else {
      manual.current = true;
      updateView({ zoom, pan: { x: pan.x + dx, y: pan.y + dy } });
    }
  }
  function finish(event: PointerEvent<SVGSVGElement>) {
    pointer.current.delete(event.pointerId);
    if (pointer.current.size === 1 && !drag.current) {
      const [id, start] = pointer.current.entries().next().value!;
      drag.current = { id, start };
    } else if (!pointer.current.size) drag.current = null;
  }

  const nodeText = nodeSize(layout).font * view.zoom, edgeText = 11 * view.zoom;
  const labels = [
    nodeText >= 8 && 'ontology-detail-node-labels',
    nodeText >= 5 && 'ontology-detail-active-node-labels',
    nodeText >= 4 && 'ontology-detail-hover-node-labels',
    edgeText >= 11 && 'ontology-detail-edge-labels',
    edgeText >= 7 && 'ontology-detail-active-edge-labels',
    edgeText >= 4 && 'ontology-detail-hover-edge-labels',
  ].filter(Boolean).join(' ');
  return <div className="ontology-graph-canvas">
    <div className="ontology-graph-viewport" tabIndex={0} role="region" aria-label="模型画布，可用方向键平移"
      onKeyDown={event => {
        if (event.key === '+' || event.key === '=' || event.key === '-') {
          event.preventDefault();
          zoomAt(event.key === '-' ? 0.8 : 1.25);
          return;
        }
        const shift = keyMoves[event.key];
        if (!shift) return;
        event.preventDefault();
        const current = viewRef.current;
        manual.current = true;
        updateView({ ...current, pan: { x: current.pan.x + shift.x, y: current.pan.y + shift.y } });
      }}>
      <svg ref={svg} width="100%" height="100%" viewBox={`0 0 ${size.x} ${size.y}`} aria-hidden="true"
        style={{ display: 'block', touchAction: 'none' }}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onPointerLeave={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) finish(event); }}
        onClickCapture={event => { if (moved.current) { event.stopPropagation(); moved.current = false; } }}>
        <style>{diagramStyle}</style>
        <g className={labels}
          transform={`translate(${size.x / 2 + view.pan.x} ${size.y / 2 + view.pan.y}) scale(${view.zoom})`}>
          <GraphMarks nodes={nodes} edges={edges} points={points} layout={layout} selectedNode={selectedNode} selectedEdge={selectedEdge}
            selectedNodes={selectedNodes} selectedEdges={selectedEdges} onNode={onNode} onEdge={onEdge} />
        </g>
      </svg>
    </div>
    <OntologyGraphControls zoomIn={() => zoomAt(1.25)} zoomOut={() => zoomAt(0.8)} fit={fit} reset={reset} />
  </div>;
}
