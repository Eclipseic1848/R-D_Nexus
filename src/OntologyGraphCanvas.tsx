import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import OntologyGraphControls from './OntologyGraphControls.tsx';
import OntologyGraphHint, { graphGroupColor } from './OntologyGraphHint.tsx';
import './ontology-graph.css';

type Point = { x: number; y: number };
type Layout = 'overview' | 'types' | 'focus' | 'scene';
export type CanvasNode = { id: string; label: string; group?: string; groupLabel?: string; position?: Point };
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
  if (layout === 'focus' && nodes.length <= 2) {
    nodes.forEach((node, i) => result.set(node.id, { x: i * 174, y: 0 }));
    return result;
  }
  const columns = Math.round(Math.sqrt(groups.size * 1.4));
  const angleStep = Math.PI * (3 - Math.sqrt(5));
  Array.from(groups.values()).forEach((members, groupIndex) => {
    const row = Math.floor(groupIndex / columns);
    const centerX = (groupIndex % columns + (row % 2) * 0.45) * 455;
    const centerY = row * 345;
    members.forEach((node, i) => {
      const angle = (i + groupIndex) * angleStep, radius = 43 * Math.sqrt(i);
      result.set(node.id, node.position ?? {
        x: centerX + Math.cos(angle) * radius * 1.2, y: centerY + Math.sin(angle) * radius * .85,
      });
    });
  });
  return result;
}

function openPosition(preferred: Point, occupied: Point[]) {
  let y = preferred.y;
  while (occupied.some(point => Math.abs(point.x - preferred.x) < 138 && Math.abs(point.y - y) < 54)) y += 60;
  return { x: preferred.x, y };
}

const nodeRadius = 9;

const zoomLevel = (value: number) => Math.max(0.07, Math.min(2.8, value));

function fitted(points: Map<string, Point>, edges: readonly CanvasEdge[], size: Point, layout?: Layout): View {
  const list = [...points.values()];
  if (!list.length) return origin;
  const width = layout === 'scene' ? 152 : 127, height = 60;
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

function border(from: Point, toward: Point) {
  const dx = toward.x - from.x, dy = toward.y - from.y;
  if (!dx && !dy) return from;
  const factor = nodeRadius / Math.hypot(dx, dy);
  return { x: from.x + dx * factor, y: from.y + dy * factor };
}

function edgeGeometry(a: Point, b: Point, index: number, count: number, reversed: boolean) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!length) {
    const right = a.x + nodeRadius * .8, reach = 43 + index * 16, spread = nodeRadius * .6;
    return {
      path: `M${right} ${a.y - spread} C${right + reach} ${a.y - 28} ${right + reach} ${a.y + 28} ${right} ${a.y + spread}`,
      label: { x: right + reach * .75, y: a.y },
      angle: 0,
    };
  }
  const bend = (index - (count - 1) / 2) * 36 * (reversed ? -1 : 1);
  const middle = {
    x: (a.x + b.x) / 2 + bend * (a.y - b.y) / length,
    y: (a.y + b.y) / 2 + bend * (b.x - a.x) / length,
  };
  const from = border(a, middle), to = border(b, middle);
  const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
  return {
    path: `M${from.x} ${from.y} Q${middle.x} ${middle.y} ${to.x} ${to.y}`,
    label: { x: (from.x + middle.x * 2 + to.x) / 4, y: (from.y + middle.y * 2 + to.y) / 4 },
    angle: angle > 90 ? angle - 180 : angle < -90 ? angle + 180 : angle,
  };
}

const EdgeMark = memo(function EdgeMark({ edge, a, b, index, count, active, muted, labelFits, marker, onEdge }: {
  edge: CanvasEdge; a: Point; b: Point; index: number; count: number; active: boolean; muted: boolean;
  labelFits: boolean; marker: string; onEdge: Props['onEdge'];
}) {
  const { path, label, angle } = useMemo(() => edgeGeometry(a, b, index, count, edge.source > edge.target),
    [a, b, index, count, edge.source, edge.target]);
  const inheritance = edge.kind === 'inheritance';
  const arrow = marker + (inheritance ? '-inheritance' : '-relation');
  return <g className={`ontology-detail-edge${active ? ' is-selected' : ''}${muted ? ' ontology-detail-muted' : ''}`}
    data-graph-edge={edge.id} data-edge-kind={edge.kind} data-edge-relation={edge.relation}
    style={{ '--ontology-active-arrow': `url(#${arrow}-active)` } as CSSProperties}
    data-edge-source={edge.source} data-edge-target={edge.target} onClick={() => onEdge(edge.id)}>
    <title>{edge.label}</title>
    <path d={path} fill="none" stroke="transparent" strokeWidth="7" vectorEffect="non-scaling-stroke" pointerEvents="stroke" />
    <path d={path} fill="none" className="ontology-detail-line" stroke={active ? '#3265a1' : '#8a9db8'} strokeWidth={active ? 1.7 : 1.2}
      strokeDasharray={inheritance ? '5 4' : undefined} markerEnd={`url(#${arrow}-${active ? 'active' : 'normal'})`} pointerEvents="none"/>
    {labelFits && <text x={label.x} y={label.y} textAnchor="middle" className="ontology-detail-edge-label" fontSize="11"
      transform={`rotate(${angle} ${label.x} ${label.y})`}
      fill="#244472" stroke="#f7faff" strokeWidth="4" paintOrder="stroke">{edge.label}</text>}
  </g>;
});

const NodeMark = memo(function NodeMark({ node, point, className, hint, tabStop, showLabel, nearRoot, onNode }: {
  node: CanvasNode; point: Point; className: string; hint?: string; tabStop: boolean; showLabel: boolean; nearRoot: boolean;
  onNode: Props['onNode'];
}) {
  return <g data-graph-node={node.id} data-node-label={node.label} role="button"
    aria-label={node.label} aria-haspopup="dialog" aria-describedby={hint} tabIndex={tabStop ? 0 : -1}
    className={className} transform={`translate(${point.x} ${point.y})`} style={{ color: graphGroupColor(node.group) }}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) onNode(node.id);
    }} onClick={() => onNode(node.id)}>
    <circle className="ontology-detail-hit" r={nodeRadius + 4} fill="transparent" />
    <circle className="ontology-detail-halo" r={nodeRadius + 6} fill="currentColor" />
    <circle className="ontology-detail-dot" r={nodeRadius} fill="currentColor" stroke="white" strokeWidth="1.4" />
    <text className={`ontology-detail-node-label${showLabel ? ' is-visible' : ''}`} y={nearRoot ? -nodeRadius - 4 : nodeRadius + 4}
      textAnchor="middle" dominantBaseline={nearRoot ? 'auto' : 'hanging'} fill="#233c58" stroke="#f7faff" strokeWidth="3.5"
      paintOrder="stroke" strokeLinejoin="round">{node.label}</text>
  </g>;
});

const GraphMarks = memo(function GraphMarks({ nodes, edges, points, layout, selectedNode, selectedEdge, selectedNodes,
  selectedEdges, inspected, zoom, tabNode, hintId, onNode, onEdge }: Omit<Props, 'layoutKey' | 'viewportKey'> & {
    points: Map<string, Point>; inspected?: string; zoom: number; tabNode: string; hintId: string;
  }) {
  const marker = useId();
  const { pairs, labels } = useMemo(() => {
    const byPair = new Map<string, CanvasEdge[]>(), degree = new Map<string, number>();
    for (const edge of edges) {
      const key = JSON.stringify([edge.source, edge.target].sort());
      const group = byPair.get(key) ?? [];
      group.push(edge);
      byPair.set(key, group);
      degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
      degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
    }
    const hubs = new Map<string, string>();
    for (const node of nodes) {
      const id = node.group ?? '', hub = hubs.get(id);
      if (!hub || (degree.get(node.id) ?? 0) > (degree.get(hub) ?? 0)) hubs.set(id, node.id);
    }
    return { pairs: [...byPair.values()], labels: new Set(hubs.values()) };
  }, [edges, nodes]);
  const activeNodes = new Set(selectedNodes), activeEdges = new Set(selectedEdges);
  if (selectedNode) activeNodes.add(selectedNode);
  if (selectedEdge) activeEdges.add(selectedEdge);
  const root = inspected ?? selectedNode;
  const hasSelection = !!inspected || nodes.some(node => activeNodes.has(node.id)) || edges.some(edge => activeEdges.has(edge.id));
  const relatedNodes = new Set(inspected ? [inspected] : activeNodes);
  const rootPoint = inspected ? points.get(inspected) : undefined;
  const rootLabel = nodes.find(node => node.id === inspected)?.label || '';
  const drawnLabels: { point: Point; halfWidth: number; halfHeight: number }[] = [];
  for (const edge of edges) {
    if (edge.source === root || edge.target === root || !inspected && activeEdges.has(edge.id)) {
      relatedNodes.add(edge.source);
      relatedNodes.add(edge.target);
    }
  }
  return <>
    <defs>
      {[false, true].flatMap(inheritance => [false, true].map(active => {
        const color = active ? '#3265a1' : '#8a9db8';
        const id = `${marker}-${inheritance ? 'inheritance' : 'relation'}-${active ? 'active' : 'normal'}`;
        return <marker key={id} id={id} viewBox="0 0 9 9" refX="8" refY="4.5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M1 .75L8 4.5L1 8.25Z" stroke={color} fill={inheritance ? '#f7faff' : color} />
        </marker>;
      }))}
    </defs>
    {pairs.flatMap(group => group.map((edge, index) => {
      const a = points.get(edge.source), b = points.get(edge.target);
      if (!a || !b) return null;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (edge.source !== edge.target && distance < nodeRadius * 2) return null;
      const incident = edge.source === root || edge.target === root;
      const active = incident || !inspected && activeEdges.has(edge.id);
      const textWidth = edge.label.length * Math.max(11, 8 * zoom);
      let labelFits = edge.source === edge.target || (distance - nodeRadius * 2) * zoom > textWidth + 14;
      if (inspected && active && labelFits) {
        const { label, angle } = edgeGeometry(a, b, index, group.length, edge.source > edge.target);
        const radians = angle * Math.PI / 180;
        const halfWidth = Math.abs(Math.cos(radians)) * textWidth / 2 + 5, halfHeight = Math.abs(Math.sin(radians)) * textWidth / 2 + 7;
        labelFits = !drawnLabels.some(other => Math.abs(label.x - other.point.x) * zoom < halfWidth + other.halfWidth
          && Math.abs(label.y - other.point.y) * zoom < halfHeight + other.halfHeight);
        if (labelFits) drawnLabels.push({ point: label, halfWidth, halfHeight });
      }
      return <EdgeMark key={edge.id} edge={edge} a={a} b={b} index={index} count={group.length} active={active}
        muted={!inspected && hasSelection && !active} labelFits={labelFits} marker={marker} onEdge={onEdge} />;
    }))}
    {nodes.map(node => {
      const point = points.get(node.id);
      if (!point) return null;
      const isRoot = node.id === inspected, related = relatedNodes.has(node.id);
      const active = !inspected && activeNodes.has(node.id);
      const muted = !inspected && hasSelection && !related;
      const showLabel = related || labels.has(node.id) || nodes.length <= 24 || layout === 'scene';
      const nearRoot = !isRoot && !!rootPoint && Math.abs(point.x - rootPoint.x) * zoom < (rootLabel.length + node.label.length) * 6 + 4
        && Math.abs(point.y - rootPoint.y) * zoom < 17;
      const className = ['ontology-detail-node', isRoot && 'is-inspected', active && 'is-selected',
        inspected && related && 'is-related', muted && 'ontology-detail-muted'].filter(Boolean).join(' ');
      return <NodeMark key={node.id} node={node} point={point} className={className} hint={isRoot ? hintId : undefined}
        tabStop={node.id === tabNode} showLabel={showLabel} nearRoot={nearRoot} onNode={onNode} />;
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
  const [labelZoom, setLabelZoom] = useState(origin.zoom);
  const [points, setPoints] = useState(() => positions(nodes, layout, selectedNode));
  const pointsRef = useRef(points);
  const viewRef = useRef(view);
  const frame = useRef(0);
  const zoomEnd = useRef(0);
  const remembered = useRef(new Map<string, Point>());
  const active = useRef({ key: viewportKey, layout: '' });
  const manual = useRef(false);
  const pointer = useRef(new Map<number, Point>());
  const drag = useRef<Drag | null>(null);
  const moved = useRef(false);
  const hintId = useId();
  const [inspection, setInspection] = useState<string>();
  const [lastFocus, setLastFocus] = useState<string>();
  const inspected = nodes.find(node => node.id === inspection);
  const tabNode = nodes.some(node => node.id === lastFocus) ? lastFocus! : selectedNode || nodes[0]?.id || '';

  function updateView(next: View) {
    viewRef.current = next;
    setView(next);
    setLabelZoom(next.zoom);
  }
  function drawGesture() {
    frame.current = 0;
    setView(viewRef.current);
    setPoints(pointsRef.current);
    const { zoom } = viewRef.current;
    // 长时间连续缩放时，每跨一倍先调整标签，避免文字随图无限放大或缩小。
    setLabelZoom(previous => zoom >= previous * 2 || zoom <= previous / 2 ? zoom : previous);
  }
  function queueGesture() {
    if (!frame.current) frame.current = requestAnimationFrame(drawGesture);
  }
  function updatePoints(next: Map<string, Point>) {
    if (samePoints(pointsRef.current, next)) return;
    pointsRef.current = next;
    setPoints(next);
  }
  function zoomAt(ratio: number, before: Point = { x: 0, y: 0 }, after = before, continuous = false) {
    const { zoom, pan } = viewRef.current;
    const next = zoomLevel(zoom * ratio);
    manual.current = true;
    if (next === zoom && before.x === after.x && before.y === after.y) return;
    const nextView = { zoom: next, pan: { x: after.x - (before.x - pan.x) * next / zoom, y: after.y - (before.y - pan.y) * next / zoom } };
    if (!continuous) return updateView(nextView);
    viewRef.current = nextView;
    queueGesture();
    window.clearTimeout(zoomEnd.current);
    zoomEnd.current = window.setTimeout(() => setLabelZoom(viewRef.current.zoom), 100);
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
      if (!event.deltaY) return;
      event.preventDefault();
      const { left, top, width, height } = element.getBoundingClientRect();
      const anchor = { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 };
      zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, anchor, anchor, true);
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      window.clearTimeout(zoomEnd.current);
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
      setInspection(undefined);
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
    setInspection(undefined);
    pointer.current.set(pointerId, pos);
    if (pointer.current.size > 1) {
      event.currentTarget.removeAttribute('data-dragging');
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
    if (!last) {
      if (event.pointerType !== 'touch' && !event.buttons) {
        setInspection((event.target as Element).closest<SVGGElement>('[data-graph-node]')?.dataset.graphNode);
      }
      return;
    }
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
      zoomAt(after / before, center(last), center(next), true);
      return;
    }
    if (drag.current?.id !== pointerId) return;
    const initial = drag.current.start;
    if (!moved.current && Math.hypot(x - initial.x, y - initial.y) < 4) return;
    if (!moved.current) currentTarget.setPointerCapture(pointerId);
    if (!currentTarget.hasAttribute('data-dragging')) currentTarget.setAttribute('data-dragging', '');
    const step = moved.current ? last : initial;
    moved.current = true;
    const dx = x - step.x, dy = y - step.y;
    const { node } = drag.current;
    const { zoom, pan } = viewRef.current;
    if (node && pointsRef.current.has(node)) {
      const point = pointsRef.current.get(node)!;
      const next = new Map(pointsRef.current);
      next.set(node, { x: point.x + dx / zoom, y: point.y + dy / zoom });
      pointsRef.current = next;
    } else {
      manual.current = true;
      viewRef.current = { zoom, pan: { x: pan.x + dx, y: pan.y + dy } };
    }
    queueGesture();
  }
  function finish(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.id === event.pointerId) event.currentTarget.removeAttribute('data-dragging');
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      drawGesture();
    }
    pointer.current.delete(event.pointerId);
    if (pointer.current.size === 1 && !drag.current) {
      const [id, start] = pointer.current.entries().next().value!;
      drag.current = { id, start };
    } else if (!pointer.current.size) drag.current = null;
  }

  const edgeText = 11 * labelZoom;
  const hintAnchor = inspected && points.get(inspected.id);
  const labels = [
    labelZoom >= .9 && 'ontology-detail-node-labels',
    edgeText >= 11 && 'ontology-detail-edge-labels',
    (inspected || edgeText >= 7) && 'ontology-detail-active-edge-labels',
    edgeText >= 4 && 'ontology-detail-hover-edge-labels',
    inspected && 'ontology-detail-inspecting',
    nodes.length > 36 && 'ontology-detail-dense',
  ].filter(Boolean).join(' ');
  return <div className="ontology-graph-canvas">
    <div className="ontology-graph-viewport" tabIndex={0} role="region" aria-label="模型画布，可用方向键平移"
      onKeyDown={event => {
        const nodeId = (event.target as Element).closest<SVGGElement>('[data-graph-node]')?.dataset.graphNode;
        if (nodeId && event.key in keyMoves) {
          event.preventDefault();
          const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
          const i = nodes.findIndex(node => node.id === nodeId);
          const target = nodes[(i + (forward ? 1 : -1) + nodes.length) % nodes.length];
          const point = points.get(target.id);
          if (point) {
            const { pan, zoom } = viewRef.current;
            if (Math.abs(pan.x + point.x * zoom) > size.x / 2 - 26 || Math.abs(pan.y + point.y * zoom) > size.y / 2 - 32) {
              manual.current = true;
              updateView({ zoom, pan: { x: -point.x * zoom, y: -point.y * zoom } });
            }
          }
          svg.current?.querySelector<SVGGElement>(`[data-graph-node="${CSS.escape(target.id)}"]`)?.focus({ preventScroll: true });
          return;
        }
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
      <svg ref={svg} width="100%" height="100%" viewBox={`0 0 ${size.x} ${size.y}`} role="group" aria-label="对象节点，方向键切换对象"
        style={{ display: 'block', touchAction: 'none' }}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onPointerLeave={event => { setInspection(undefined); if (!event.currentTarget.hasPointerCapture(event.pointerId)) finish(event); }}
        onFocus={event => {
          const node = (event.target as Element).closest<SVGGElement>('[data-graph-node]');
          if (node) {
            setLastFocus(node.dataset.graphNode);
            if (node.matches(':focus-visible')) setInspection(node.dataset.graphNode);
          }
        }}
        onBlur={() => setInspection(undefined)}
        onClickCapture={event => { setInspection(undefined); if (moved.current) { event.stopPropagation(); moved.current = false; } }}>
        <g className={labels}
          style={{ '--graph-node-font': Math.min(54, Math.max(8, 12 / labelZoom)) + 'px',
            '--graph-edge-font': Math.min(37, Math.max(8, 11 / labelZoom)) + 'px',
            '--graph-node-hit': Math.min(24, Math.max(nodeRadius + 4, 11 / labelZoom)) + 'px' } as CSSProperties}
          transform={`translate(${size.x / 2 + view.pan.x} ${size.y / 2 + view.pan.y}) scale(${view.zoom})`}>
          <GraphMarks nodes={nodes} edges={edges} points={points} layout={layout} selectedNode={selectedNode} selectedEdge={selectedEdge}
            selectedNodes={selectedNodes} selectedEdges={selectedEdges} inspected={inspected?.id} zoom={labelZoom} tabNode={tabNode} hintId={hintId}
            onNode={onNode} onEdge={onEdge} />
        </g>
      </svg>
      {inspected && hintAnchor && <OntologyGraphHint id={hintId} label={inspected.label} detail={(inspected.groupLabel || '业务对象') + ' · 单击查看定义'} size={size}
        point={{ x: size.x / 2 + view.pan.x + hintAnchor.x * view.zoom, y: size.y / 2 + view.pan.y + hintAnchor.y * view.zoom }} />}
    </div>
    <OntologyGraphControls zoomIn={() => zoomAt(1.25)} zoomOut={() => zoomAt(0.8)} fit={fit} reset={reset} />
  </div>;
}
