import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import OntologyGraphControls from './OntologyGraphControls.tsx';
import type { GraphGroup, GraphGroupEdge } from './ontologyGraphModel.ts';

type Point = { x: number; y: number };
type View = { pan: Point; zoom: number };
type Props = {
  groups: GraphGroup[];
  edges: GraphGroupEdge[];
  selectedEdge: string;
  onNode: (id: string) => void;
  onEdge: (id: string) => void;
};

const nodeWidth = 148;
const nodeHeight = 50;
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
  const fraction = Math.min(nodeWidth / 2 / Math.abs(x), nodeHeight / 2 / Math.abs(y));
  return { x: center.x + fraction * x, y: center.y + fraction * y };
}

export default function OntologyGraphOverview({ groups, edges, selectedEdge, onNode, onEdge }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [size, setSize] = useState({ x: 760, y: 420 });
  const [view, setView] = useState(centered);
  const [hover, setHover] = useState('');
  const tip = useId();
  const compact = size.x < 500;
  const columns = compact ? 3 : 4;
  const dx = compact ? 170 : 220;
  const dy = compact ? 84 : 154;
  const positions = new Map(groups.map(({ id }, index) => [id, { x: index % columns * dx, y: Math.floor(index / columns) * dy }]));
  const extentX = (Math.min(columns, groups.length) - 1) * dx;
  const extentY = Math.max(0, Math.ceil(groups.length / columns) - 1) * dy;
  const scale = Math.min(1.45, (size.x - 30) / (extentX + nodeWidth), (size.y - 40) / (extentY + nodeHeight));
  const edgePairs = new Set(edges.map(({ source, target }) => source + '/' + target));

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
      setView(current => ({ ...current, zoom: Math.min(4, Math.max(0.45, current.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1))) }));
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); element.removeEventListener('wheel', wheel); };
  }, []);

  function changeZoom(ratio: number) {
    setView(current => ({ ...current, zoom: Math.min(4, Math.max(0.45, current.zoom * ratio)) }));
  }
  function startDrag(event: PointerEvent<SVGSVGElement>) {
    if (event.target !== event.currentTarget || event.button !== 0) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: PointerEvent<SVGSVGElement>) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    setView(current => panBy(current, event.clientX - start.x, event.clientY - start.y));
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }

  return <div className="ontology-graph-canvas">
    <div className="ontology-graph-viewport" role="region" tabIndex={0} aria-label="模型画布，可用方向键平移"
      onKeyDown={event => {
        const shift = arrowKeys[event.key];
        if (shift) { event.preventDefault(); setView(current => panBy(current, shift.x, shift.y)); }
      }}>
      <svg ref={svg} width="100%" height="100%" viewBox={`0 0 ${size.x} ${size.y}`} aria-hidden="true"
        style={{ display: 'block', touchAction: 'none' }}
        onPointerDown={startDrag} onPointerMove={moveDrag} onLostPointerCapture={() => { drag.current = null; }}>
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
            const active = hover === edge.id || selectedEdge === edge.id;
            return <g key={edge.id} style={{ cursor: 'pointer' }} data-overview-edge={edge.id} onClick={() => onEdge(edge.id)}
              onPointerEnter={() => setHover(edge.id)} onPointerLeave={() => setHover('')}>
              <title>{edge.label}</title>
              <path d={path} fill="none" stroke="transparent" strokeWidth="14" />
              <path d={path} fill="none" stroke={active ? '#275cb2' : '#8299b8'} strokeWidth={active ? 2 : 1}
                opacity={active ? 1 : 0.66} markerEnd={`url(#${tip}${active ? 1 : 0})`} pointerEvents="none" />
              {active && <text x={x} y={y + 5} textAnchor="middle" fontSize="12" fill="#244472" stroke="#f4f7fb"
                strokeWidth="5" paintOrder="stroke" pointerEvents="none">{edge.label}</text>}
            </g>;
          })}
          {groups.map(group => {
            const point = positions.get(group.id)!;
            const active = hover === group.id;
            return <g key={group.id} transform={`translate(${point.x} ${point.y})`} data-overview-group={group.id}
              style={{ cursor: 'pointer' }} onClick={() => onNode(group.id)}
              onPointerEnter={() => setHover(group.id)} onPointerLeave={() => setHover('')}>
              <rect x={-nodeWidth / 2} y={-nodeHeight / 2} width={nodeWidth} height={nodeHeight} rx="8"
                fill={active ? '#eaf2ff' : '#fff'} stroke={active ? '#275cb2' : '#789aca'} strokeWidth={active ? 2 : 1.2} />
              <text textAnchor="middle" fill="#243852" fontSize="14" fontWeight="600" pointerEvents="none">
                <tspan x="0" y="-1">{group.label}</tspan><tspan x="0" y="16">{group.members.length} 类</tspan>
              </text>
            </g>;
          })}
        </g>
      </svg>
    </div>
    <OntologyGraphControls zoomIn={() => changeZoom(1.25)} zoomOut={() => changeZoom(0.8)}
      fit={() => setView(centered)} reset={() => setView(centered)} />
  </div>;
}
