import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import { SIM_SITE, type Annotation, type Shape, type MapPoint } from '@cockpit/protocol';
import { draw, positions } from './mapShapes';
import { setView, tuneScene, viewerOptions } from './CesiumMap';

export interface ResponseMarker extends MapPoint {
  id: string;
  label: string;
  color: string;
}

interface Props {
  markers: ResponseMarker[];
  annotations: Annotation[];
  draft?: Shape;
  zoomTo?: Annotation;
  snapshot?: Annotation;
  focus?: MapPoint;
  moving: boolean;
  onMove: (where: MapPoint) => void;
}

function center(viewer: Cesium.Viewer, target: MapPoint) {
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(target.longitude, target.latitude, 1200),
    duration: 0.5,
  });
}

export function ResponseMap({ markers, annotations, draft, zoomTo, snapshot, focus, moving, onMove }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const previous = useRef(new Map<string, ResponseMarker>());
  const viewer = useRef<Cesium.Viewer>();
  const [failed, setFailed] = useState(false);
  const pick = useRef<Props['onMove']>();
  pick.current = moving ? onMove : undefined;

  useEffect(() => {
    let map: Cesium.Viewer;
    try {
      map = new Cesium.Viewer(container.current!, viewerOptions());
    } catch {
      setFailed(true);
      return;
    }
    viewer.current = map;
    tuneScene(map);
    map.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(SIM_SITE.longitude, SIM_SITE.latitude, 1200) });
    const handler = new Cesium.ScreenSpaceEventHandler(map.canvas);
    handler.setInputAction(({ position }: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      if (!pick.current) return;
      const point = map.camera.pickEllipsoid(position);
      if (!point) return;
      const coords = Cesium.Cartographic.fromCartesian(point);
      pick.current({ latitude: Cesium.Math.toDegrees(coords.latitude), longitude: Cesium.Math.toDegrees(coords.longitude) });
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    return () => {
      handler.destroy();
      map.destroy();
      previous.current.clear();
      viewer.current = undefined;
    };
  }, []);

  useEffect(() => {
    const map = viewer.current;
    if (!map) return;
    const ids = new Set(markers.map(m => m.id));
    for (const entity of map.entities.values.slice()) {
      if (entity.id.startsWith('mark:')) continue;
      if (!ids.has(entity.id)) {
        map.entities.remove(entity);
        previous.current.delete(entity.id);
      }
    }
    for (const marker of markers) {
      const last = previous.current.get(marker.id);
      previous.current.set(marker.id, marker);
      const entity = map.entities.getOrCreateEntity(marker.id);
      if (last?.latitude !== marker.latitude || last.longitude !== marker.longitude) {
        entity.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(marker.longitude, marker.latitude));
      }
      if (last?.color === marker.color && last.label === marker.label) continue;
      const color = Cesium.Color.fromCssColorString(marker.color);
      entity.point = new Cesium.PointGraphics({ color, pixelSize: 16, outlineColor: Cesium.Color.WHITE, outlineWidth: 3 });
      entity.label = new Cesium.LabelGraphics({
        text: marker.label, font: 'bold 14px sans-serif', showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#10213cec'),
        pixelOffset: new Cesium.Cartesian2(0, -28),
      });
    }
    map.scene.requestRender();
  }, [markers]);

  useEffect(() => {
    const map = viewer.current;
    if (!map) return;
    for (const mark of annotations) draw(map.entities, 'mark:' + mark.id, mark);
    map.scene.requestRender();
    return () => {
      if (!map.isDestroyed()) annotations.forEach(a => map.entities.removeById('mark:' + a.id));
    };
  }, [annotations]);

  useEffect(() => {
    const map = viewer.current;
    if (!map || !draft) return;
    draw(map.entities, 'mark:draft', draft, true);
    map.scene.requestRender();
    return () => {
      if (map.isDestroyed()) return;
      for (const entity of map.entities.values.slice()) {
        if (entity.id.startsWith('mark:draft')) map.entities.remove(entity);
      }
      map.scene.requestRender();
    };
  }, [draft]);

  useEffect(() => {
    const map = viewer.current;
    if (!map || !snapshot) return;
    draw(map.entities, 'mark:snapshot', snapshot, false, true);
    map.scene.requestRender();
    return () => {
      if (map.isDestroyed()) return;
      map.entities.removeById('mark:snapshot');
      map.scene.requestRender();
    };
  }, [snapshot]);

  useEffect(() => {
    const map = viewer.current;
    if (!map || !zoomTo) return;
    const sphere = Cesium.BoundingSphere.fromPoints(positions(zoomTo));
    map.camera.flyToBoundingSphere(sphere, {
      duration: 0.5, offset: new Cesium.HeadingPitchRange(0, -Math.PI / 2, Math.max(450, sphere.radius * 4)),
    });
  }, [zoomTo]);

  useEffect(() => {
    if (viewer.current && focus) center(viewer.current, focus);
  }, [focus]);

  if (failed) return <div className="no-map">Map unavailable. Enable WebGL to see the positions listed beside the map.</div>;
  return <div className={'response-map' + (moving ? ' picking' : '')}>
    <div className="map-container" ref={container} />
    <div className="map-tools">
      <button onClick={() => center(viewer.current!, SIM_SITE)}>Site</button>
      <button onClick={() => setView(viewer.current!, '2d')}>2D</button>
      <button onClick={() => setView(viewer.current!, '3d')}>3D</button>
    </div>
  </div>;
}
