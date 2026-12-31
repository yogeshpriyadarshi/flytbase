import { expect, it } from 'vitest';
import { Cartographic, EntityCollection, JulianDate, Math as GeoMath } from 'cesium';
import { draw } from './mapShapes';

const points = [
  { latitude: 18.56131, longitude: 73.69443 },
  { latitude: 18.561, longitude: 73.694 },
  { latitude: 18.562, longitude: 73.69 },
];

it('places a pin at the supplied latitude and longitude', () => {
  const entities = new EntityCollection();
  draw(entities, 'pin', { kind: 'pin', label: 'Rally', points: [points[0]] });
  const pos = entities.getById('pin')!.position!.getValue(JulianDate.now())!;
  const where = Cartographic.fromCartesian(pos);
  expect(GeoMath.toDegrees(where.latitude)).toBeCloseTo(points[0].latitude, 7);
  expect(GeoMath.toDegrees(where.longitude)).toBeCloseTo(points[0].longitude, 7);
});

it('closes restricted boundaries, keeps lines open and skips draft fills', () => {
  const entities = new EntityCollection();
  const time = JulianDate.now();
  const zone = { kind: 'restricted' as const, label: 'Tank', points };
  draw(entities, 'zone', zone);
  draw(entities, 'draft', zone, true);
  draw(entities, 'line', { ...zone, kind: 'line' });
  const mark = entities.getById('zone')!;
  expect(mark.label!.text!.getValue(time)).toContain('NO ENTRY');
  const edge = mark.polyline!.positions!.getValue(time);
  expect(edge).toHaveLength(4);
  expect(edge[3]).toEqual(edge[0]);
  expect(mark.polygon!.hierarchy!.getValue(time).positions).toHaveLength(3);
  expect(entities.getById('line')!.polyline!.positions!.getValue(time)).toHaveLength(3);
  expect(entities.getById('draft')!.polygon).toBeUndefined();
});
