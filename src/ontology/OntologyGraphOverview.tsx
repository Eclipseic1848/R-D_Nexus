import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import OntologyGraphControls from './OntologyGraphControls.tsx';
import OntologyGraphHint, { graphGroupColor } from './OntologyGraphHint.tsx';
import type { GraphGroup, GraphGroupEdge } from './ontologyGraphModel.ts';
import { pinchChange } from './ontologyGraphGesture.ts';

type Point = { x: number; y: number };
type View = { pan: Point; zoom: number };
type Props = {
  groups: GraphGroup[];
  edges: GraphGroupEdge[];
  selectedEdge: string;
  onNode: (id: string) => void;
  onEdge: (id: string) => void;
};

const nodeRadius = 9;
const centered = { pan: { x: 0, y: 0 }, zoom: 1 };
const arrowKeys: Record<string, Point> = {
  ArrowLeft: { x: 55, y: 0 }, ArrowRight: { x: -55, y: 0 }, ArrowUp: { x: 0, y: 55 }, ArrowDown: { x: 0, y: -55 },
};

function panBy(view: View, x: number, y: number) {
  return { ...view, pan: { x: view.pan.x + x, y: view.pan.y + y } };
}

function onBorder(center: Point, toward: Point) {
  const x = toward.x - center.x;
  const y = toward.y - center.y;
  const fraction = (nodeRadius + 3) / Math.hypot(x, y);
  return { x: center.x + fraction * x, y: center.y + fraction * y };
}

export default function OntologyGraphOverview({ groups, edges, selectedEdge, onNode, onEdge }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const [size, setSize] = useState({ x: 760, y: 420 });
  const [view, setView] = useState(centered);
  const [hover, setHover] = useState<{ id: string; point: Point } | null>(null);
  const tip = useId();
  const compact = size.x < 500;
  const columns = compact ? 3 : 4;
  const dx = compact ? 140 : 202;
  const dy = compact ? 108 : 144;
  const positions = new Map(groups.map(({ id }, index) => {
    const row = Math.floor(index / columns), col = index % columns;
    return [id, { x: (col + .24 * (row % 2)) * dx, y: row * dy + (col % 2) * 24 }];
  }));
  const extentX = Math.max(0, ...Array.from(positions.values(), p => p.x));
  const extentY = Math.max(0, ...Array.from(positions.values(), p => p.y));
  const scale = Math.min(1.45, (size.x - 20) / (extentX + 106), (size.y - 42) / (extentY + 66));
  const edgePairs = new Set(edges.map(({ source, target }) => source + '/' + target));
  const groupHint = groups.find(group => group.id === hover?.id);
  const neighbors = new Set<string>();
  for (const edge of edges) {
    if (edge.source === groupHint?.id) neighbors.add(edge.target);
    if (edge.target === groupHint?.id) neighbors.add(edge.source);
  }

  useLayoutEffect(() => {
    const element = svg.current!;
    function resize() {
      const { width, height } = element.getBoundingClientRect();
      if (width > 30 && height > 40) setSize(current => current.x === width && current.y === height ? current : { x: width, y: height });
    }
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const { left, top, width, height } = element.getBoundingClientRect();
      setHover(null);
      changeZoom(event.deltaY < 0 ? 1.1 : 1 / 1.1, { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 });
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); element.removeEventListener('wheel', wheel); };
  }, []);

  function changeZoom(ratio: number, before: Point = { x: 0, y: 0 }, after = before) {
    setView(current => {
      const zoom = Math.min(4, Math.max(0.45, current.zoom * ratio));
      const factor = zoom / current.zoom;
      return { zoom, pan: {
        x: after.x + (current.pan.x - before.x) * factor,
        y: after.y + (current.pan.y - before.y) * factor,
      } };
    });
  }
  function highlight(id: string, clientX: number, clientY: number) {
    if (pointers.current.size) return;
    const { left, top } = svg.current!.getBoundingClientRect();
    setHover({ id, point: { x: clientX - left, y: clientY - top } });
  }
  function startDrag(event: PointerEvent<SVGSVGElement>) {
    const { pointerId, pointerType, target, currentTarget } = event;
    if (event.button !== 0 || (pointerType !== 'touch' && target !== currentTarget)) return;
    setHover(null);
    pointers.current.set(pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size > 1) {
      for (const id of pointers.current.keys()) currentTarget.setPointerCapture(id);
    } else if (target === currentTarget) currentTarget.setPointerCapture(pointerId);
  }
  function moveDrag(event: PointerEvent<SVGSVGElement>) {
    const { pointerId, clientX: x, clientY: y, currentTarget } = event;
    const start = pointers.current.get(pointerId);
    if (!start) return;
    const next = { x, y };
    if (pointers.current.size === 1 && !currentTarget.hasPointerCapture(pointerId)) {
      if (Math.hypot(x - start.x, y - start.y) < 4) return;
      currentTarget.setPointerCapture(pointerId);
    }
    pointers.current.set(pointerId, next);
    if (pointers.current.size > 1) {
      const pair = [...pointers.current.entries()].slice(0, 2);
      if (!pair.some(([id]) => id === pointerId)) return;
      const [, other] = pair.find(([id]) => id !== pointerId)!;
      const change = pinchChange(start, next, other, currentTarget.getBoundingClientRect());
      if (change) changeZoom(change.ratio, change.before, change.after);
      return;
    }
    setView(current => panBy(current, x - start.x, y - start.y));
  }
  function endDrag(event: PointerEvent<SVGSVGElement>) {
    pointers.current.delete(event.pointerId);
  }

  return <div className="ontology-graph-canvas">
    <div className="ontology-graph-viewport" role="region" tabIndex={0} aria-label="模型画布，可用方向键平移"
      onKeyDown={event => {
        const shift = arrowKeys[event.key];
        if (shift) { event.preventDefault(); setHover(null); setView(current => panBy(current, shift.x, shift.y)); }
      }}>
      <svg ref={svg} width="100%" height="100%" viewBox={`0 0 ${size.x} ${size.y}`} role="group" aria-label="业务领域关系"
        style={{ display: 'block', touchAction: 'none' }}
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
        onLostPointerCapture={event => { if (event.target === event.currentTarget) endDrag(event); }}>
        <defs>{['#8299b8', '#275cb2'].map((color, index) => <marker key={color} id={tip + index} viewBox="0 0 8 8"
          refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill={color} /></marker>)}</defs>
        <g transform={`translate(${size.x / 2 + view.pan.x} ${size.y / 2 + view.pan.y}) scale(${scale * view.zoom}) translate(${-extentX / 2} ${-extentY / 2})`}>
          {edges.map(edge => {
            const a = positions.get(edge.source);
            const b = positions.get(edge.target);
            if (!a || !b) return null;
            const length = Math.hypot(b.x - a.x, b.y - a.y);
            const bend = edgePairs.has(edge.target + '/' + edge.source) ? 25 : 0;
            const x = (a.x + b.x) / 2 + bend * (a.y - b.y) / length;
            const y = (a.y + b.y) / 2 + bend * (b.x - a.x) / length;
            const from = onBorder(a, { x, y }), to = onBorder(b, { x, y });
            const path = `M${from.x} ${from.y} Q${x} ${y} ${to.x} ${to.y}`;
            const related = !!groupHint && (edge.source === groupHint.id || edge.target === groupHint.id);
            const selected = hover?.id === edge.id || (!groupHint && selectedEdge === edge.id);
            const active = selected || related;
            return <g key={edge.id} style={{ cursor: 'pointer' }} data-overview-edge={edge.id} onClick={() => onEdge(edge.id)}
              data-emphasis={groupHint ? (related ? 'neighbor' : 'muted') : undefined} aria-hidden="true"
              onPointerEnter={event => { if (event.pointerType !== 'touch') highlight(edge.id, event.clientX, event.clientY); }}
              onPointerLeave={() => setHover(null)}>
              <path d={path} fill="none" stroke="transparent" strokeWidth="14" />
              <path d={path} fill="none" stroke={active ? '#275cb2' : '#8299b8'} strokeWidth={active ? 2 : 1}
                opacity={active ? .85 : groupHint ? .035 : .28} markerEnd={`url(#${tip}${active ? 1 : 0})`} pointerEvents="none" />
              {selected && <text x={x} y={y + 5} textAnchor="middle" fontSize="12" fill="#244472" stroke="#f4f7fb"
                strokeWidth="5" paintOrder="stroke" pointerEvents="none">{edge.label}</text>}
            </g>;
          })}
          {groups.map(group => {
            const point = positions.get(group.id)!;
            const active = groupHint?.id === group.id;
            const nearby = neighbors.has(group.id);
            return <g key={group.id} transform={`translate(${point.x} ${point.y})`} data-overview-group={group.id}
              role="button" tabIndex={0} aria-label={group.label + '，' + group.members.length + ' 个类型'}
              aria-describedby={active ? tip + '-group' : undefined}
              data-emphasis={groupHint ? (active ? 'focus' : nearby ? 'neighbor' : 'muted') : undefined}
              opacity={groupHint && !active && !nearby ? .24 : 1}
              style={{ cursor: 'pointer' }} onClick={() => onNode(group.id)}
              onPointerEnter={event => { if (event.pointerType !== 'touch') highlight(group.id, event.clientX, event.clientY); }}
              onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
              onFocus={event => {
                if (!event.currentTarget.matches(':focus-visible')) return;
                const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
                highlight(group.id, left + width / 2, top + height / 2);
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onNode(group.id); }
              }}>
              <rect x="-49" y="-17" width="98" height="55" fill="transparent" />
              {active && <circle r={nodeRadius + 5} fill="none" stroke="var(--primary)" strokeWidth="1.5" />}
              <circle r={nodeRadius} fill={graphGroupColor(group.id)} stroke="#fff" strokeWidth="2" />
              <text textAnchor="middle" y="32" fill="var(--ink)" fontSize="15" fontWeight="600"
                stroke="var(--surface-soft)" strokeWidth="5" strokeLinejoin="round" paintOrder="stroke" pointerEvents="none">{group.label}</text>
            </g>;
          })}
        </g>
      </svg>
      {groupHint && hover && <OntologyGraphHint id={tip + '-group'} label={groupHint.label} detail={groupHint.members.length + ' 个类型 · 查看领域类型'}
        point={hover.point} size={size} />}
    </div>
    <OntologyGraphControls zoomIn={() => changeZoom(1.25)} zoomOut={() => changeZoom(0.8)}
      fit={() => setView(centered)} reset={() => setView(centered)} />
  </div>;
}
