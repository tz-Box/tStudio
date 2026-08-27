import React, { useState, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { localMapService } from '../services/LocalMapService';

/**
 * LocalMapOverlay —— 本地 PCD 地图叠加显示
 *
 * 直接挂场景根（不包 TFWrapper、不平移）：PCD 地图原点与前端世界原点对齐。
 * 订阅 localMapService，version 变化时重建 BufferGeometry（旧的 dispose）。
 */
function LocalMapOverlay() {
  const [snapshot, setSnapshot] = useState(() => localMapService.getSnapshot());

  useEffect(() => localMapService.subscribe(setSnapshot), []);

  const geometry = useMemo(() => {
    const { geometryData } = snapshot;
    if (!geometryData) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(geometryData.positions, 3));
    if (geometryData.colors) {
      g.setAttribute('color', new THREE.BufferAttribute(geometryData.colors, 3));
    }
    return g;
  }, [snapshot.version, snapshot.geometryData]);

  // 重建/卸载时释放旧 geometry，避免内存泄漏
  useEffect(() => () => { if (geometry) geometry.dispose(); }, [geometry]);

  if (!snapshot.visible || !geometry) return null;
  const hasColors = !!snapshot.geometryData.colors;

  return (
    <points geometry={geometry} name="local-pcd-map">
      <pointsMaterial
        size={0.06}
        vertexColors={hasColors}
        color={hasColors ? '#ffffff' : '#7ec8e3'}
        sizeAttenuation={true}
      />
    </points>
  );
}

export default LocalMapOverlay;
