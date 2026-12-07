import { useLayoutEffect, useRef } from 'react';
import { ArrowUpRight, Network } from 'lucide-react';
import { titleOf } from '../api/api';

export function RelationGraph({ record, records, edges, catalog, open, showAll }) {
  const root = useRef(), canvas = useRef();
  const connected = edges.filter(e => e.source === record.id || e.target === record.id);
  const visibleNodes = [...new Set(connected.flatMap(e => [e.source, e.target]))].filter(id => id !== record.id).map(id => records.find(r => r.id === id)).filter(Boolean);
  const nodes = visibleNodes.slice(0, 10);
  useLayoutEffect(() => {
    const draw = () => {
      const el = root.current, c = canvas.current, box = el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      c.width = box.width * dpr; c.height = box.height * dpr;
      const ctx = c.getContext('2d'); ctx.scale(dpr, dpr); ctx.strokeStyle = '#93a9c6'; ctx.lineWidth = 1.2;
      const loc = id => { const n = [...el.querySelectorAll('[data-node]')].find(x => x.dataset.node === id); if (!n) return null; const b = n.getBoundingClientRect(); return { x: b.x - box.x + b.width / 2, y: b.y - box.y + b.height / 2, w: b.width, h: b.height }; };
      for (const edge of connected) {
        const a = loc(edge.source), b = loc(edge.target); if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const startRatio = Math.min(a.w / 2 / Math.abs(dx), a.h / 2 / Math.abs(dy));
        const endRatio = Math.min(b.w / 2 / Math.abs(dx), b.h / 2 / Math.abs(dy));
        const end = { x: b.x - dx * endRatio, y: b.y - dy * endRatio }, angle = Math.atan2(dy, dx);
        ctx.beginPath(); ctx.moveTo(a.x + dx * startRatio, a.y + dy * startRatio); ctx.lineTo(end.x, end.y); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(end.x, end.y); ctx.lineTo(end.x - 7 * Math.cos(angle - .42), end.y - 7 * Math.sin(angle - .42)); ctx.lineTo(end.x - 7 * Math.cos(angle + .42), end.y - 7 * Math.sin(angle + .42)); ctx.closePath(); ctx.fillStyle = '#6c88ac'; ctx.fill();
      }
    };
    const observer = new ResizeObserver(draw); observer.observe(root.current); draw(); return () => observer.disconnect();
  }, [record.id, records, edges]);
  return <div className="relation-board" ref={root}><canvas ref={canvas} aria-hidden="true" />
    <div className="relation-center" data-node={record.id}><Network size={21} /><b>{titleOf(record)}</b><small>{catalog.classes[record.type]?.name} · {record.id}</small></div>
    <div className="relation-neighbors">{nodes.map(node => {
      const edge = connected.find(e => e.source === node.id || e.target === node.id);
      return <button key={node.id} data-node={node.id} onClick={() => open(node.id)} className="relation-node"><span>{catalog.classes[node.type]?.name}<ArrowUpRight size={13} /></span><b>{titleOf(node)}</b><small>{edge?.source === record.id ? '→ ' : '← '}{edge?.label}</small></button>;
    })}</div>
    {!nodes.length && <p className="muted">尚无直接关联记录</p>}
    <div className="graph-caption">显示 {nodes.length} 个直接关联对象{visibleNodes.length > nodes.length && <>，共 {visibleNodes.length} 个。 <button type="button" className="text-button" onClick={showAll}>查看全部关联对象</button></>}</div>
  </div>;
}

export function impactOf(id, edges, depth = 3) {
  const paths = [], visited = new Set([id]); let frontier = [{ id, path: [] }];
  for (let d = 0; d < depth; d++) {
    const next = [];
    for (const item of frontier) for (const edge of edges) {
      if (edge.source !== item.id && edge.target !== item.id) continue;
      const target = edge.source === item.id ? edge.target : edge.source;
      if (visited.has(target)) continue;
      visited.add(target); const step = { id: target, path: [...item.path, `${edge.source === item.id ? '→' : '←'} ${edge.label}`], depth: d + 1 };
      paths.push(step); next.push(step);
    }
    frontier = next;
  }
  return paths;
}
