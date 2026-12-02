type Point = { x: number; y: number };

export function pinchChange(last: Point, next: Point, other: Point, box: DOMRect) {
  const before = Math.hypot(last.x - other.x, last.y - other.y);
  if (!before) return;
  const center = (point: Point) => ({
    x: (point.x + other.x - box.width) / 2 - box.left,
    y: (point.y + other.y - box.height) / 2 - box.top,
  });
  return { ratio: Math.hypot(next.x - other.x, next.y - other.y) / before, before: center(last), after: center(next) };
}
