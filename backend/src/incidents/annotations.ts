import { annotationKinds, minimumVertices, vertexLimit, type AnnotationChange, type MapPoint } from '@cockpit/protocol';

function turn(a: MapPoint, b: MapPoint, c: MapPoint) {
  return Math.sign((b.longitude - a.longitude) * (c.latitude - a.latitude)
    - (b.latitude - a.latitude) * (c.longitude - a.longitude));
}

function crosses(a: MapPoint, b: MapPoint, c: MapPoint, d: MapPoint) {
  for (const axis of ['latitude', 'longitude'] as const) {
    if (Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis])
      || Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis])) return false;
  }
  return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
}

// Check a local incident perimeter before giving Cesium a polygon to triangulate.
function simpleBoundary(points: MapPoint[]) {
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    if (!turn(points[i], points[next], points[(i + 2) % n])) return false;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (crosses(points[i], points[next], points[j], points[(j + 1) % n])) return false;
    }
  }
  return true;
}

export function validateChange(change: AnnotationChange): string | undefined {
  if (typeof change?.id !== 'string' || !/^[a-f0-9]{64}$/.test(change.id)
    || !Number.isSafeInteger(change.version) || change.version < 0) return 'Invalid annotation reference.';
  const shape = change.shape;
  if (shape === null && change.version > 0) return;
  if (!shape || !annotationKinds.includes(shape.kind)) return 'Choose a map tool.';
  if (typeof shape.label !== 'string' || !shape.label.trim() || shape.label.length > 80) return 'Enter a label of up to 80 characters.';
  const { points, kind } = shape;
  if (!Array.isArray(points) || points.length < minimumVertices[kind] || points.length > vertexLimit
    || (kind === 'pin' && points.length !== 1)) return 'Invalid number of points.';
  const seen = new Set<string>();
  for (const p of points) {
    if (!p || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)
      || Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180) return 'Invalid coordinates.';
    const key = p.latitude + ',' + p.longitude;
    if (seen.has(key)) return 'Choose distinct points. Areas close automatically.';
    seen.add(key);
  }
  if ((kind === 'area' || kind === 'restricted') && !simpleBoundary(points)) {
    return 'Draw a boundary without crossing edges or straight-through corners.';
  }
}
