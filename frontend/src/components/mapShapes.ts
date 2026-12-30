import * as Cesium from 'cesium';
import type { Shape } from '@cockpit/protocol';

const colors = { pin: '#ffcd38', line: '#30d5ff', area: '#ac82ff', restricted: '#ff4157' };

export function positions(shape: Shape) {
  return shape.points.map(p => Cesium.Cartesian3.fromDegrees(p.longitude, p.latitude, 1));
}

export function draw(entities: Cesium.EntityCollection, id: string, shape: Shape, draft = false, historical = false) {
  if (!shape.points.length) return;
  const points = positions(shape);
  const color = Cesium.Color.fromCssColorString(historical ? '#fa5db1' : draft ? '#ffffff' : colors[shape.kind]);
  const area = shape.kind === 'area' || shape.kind === 'restricted';
  const closed = area && points.length >= 3;
  const prefix = historical ? 'Snapshot · ' : draft ? 'Draft · ' : shape.kind === 'restricted' ? 'NO ENTRY · ' : '';
  entities.add({
    id, position: points[0],
    point: { color, pixelSize: 13, outlineColor: Cesium.Color.BLACK, outlineWidth: 2 },
    label: {
      text: prefix + (shape.label.trim() || shape.kind), font: 'bold 14px sans-serif', fillColor: color,
      showBackground: true, backgroundColor: Cesium.Color.fromCssColorString('#0a192bf2'),
      pixelOffset: new Cesium.Cartesian2(0, -22), disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
    polyline: points.length < 2 ? undefined : {
      positions: closed ? [...points, points[0]] : points, width: 4,
      material: draft || historical ? new Cesium.PolylineDashMaterialProperty({ color }) : color,
    },
    // Only triangulate validated, published polygons.
    polygon: closed && !draft && !historical ? { hierarchy: points, height: 0.5, material: color.withAlpha(0.32) } : undefined,
  });
  if (draft) points.slice(1).forEach((position, index) => entities.add({
    id: id + ':' + index, position, point: { color, pixelSize: 9, outlineColor: Cesium.Color.BLACK, outlineWidth: 2 },
  }));
}
