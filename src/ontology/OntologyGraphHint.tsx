import './ontology-graph-hint.css';

const colors: Record<string, string> = {
  D01: '#88619a', D02: '#3673b7', D03: '#7059ac', D04: '#288293',
  D05: '#198573', D06: '#9c7643', D07: '#4c7c50', D08: '#a55e75',
  D09: '#ad6744', D10: '#607ab0', D11: '#577a8e',
};

export function graphGroupColor(groupId?: string) {
  return colors[groupId || ''] || '#66778c';
}

type Point = { x: number; y: number };

export default function OntologyGraphHint({ label, detail, point, size, id }: {
  label: string; detail: string; point: Point; size: Point; id?: string;
}) {
  const width = Math.min(186, size.x - 16);
  const left = point.x + 14 + width < size.x ? point.x + 14 : point.x - 14 - width;
  const vertical = point.y > size.y / 2 ? { bottom: Math.max(8, size.y - point.y + 12) }
    : { top: Math.max(8, point.y + 12) };
  return <div role="tooltip" id={id} className="ontology-graph-hint"
    style={{ width, left: Math.max(8, Math.min(size.x - width - 8, left)), ...vertical }}>
    <strong>{label}</strong><span>{detail}</span>
  </div>;
}
