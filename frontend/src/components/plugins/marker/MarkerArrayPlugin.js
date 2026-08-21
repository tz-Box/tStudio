import React, { useMemo, useRef, useLayoutEffect } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import { VisualizationPlugin } from '../base/VisualizationPlugin';
import TFWrapper from '../base/TFWrapper';

// Marker 类型常量（visualization_msgs/Marker）
const MarkerType = {
  ARROW: 0,
  CUBE: 1,
  SPHERE: 2,
  CYLINDER: 3,
  LINE_STRIP: 4,
  LINE_LIST: 5,
  CUBE_LIST: 6,
  SPHERE_LIST: 7,
  POINTS: 8,
  TEXT_VIEW_FACING: 9,
  MESH: 10,
  TRIANGLE_LIST: 11,
};

// 单个 marker 的颜色（支持 per-vertex colors 覆盖 marker.color）
function markerColor(marker, fallback = '#ffffff') {
  const c = marker.color;
  if (c && typeof c.r === 'number') return new THREE.Color(c.r, c.g, c.b);
  return new THREE.Color(fallback);
}

function markerOpacity(marker, configOpacity) {
  const a = marker.color?.a;
  if (typeof a === 'number' && a >= 0 && a < 1.0) return a;
  return configOpacity;
}

/**
 * 列表类 marker（CUBE_LIST / SPHERE_LIST）—— InstancedMesh 单次 draw call，
 * 体素地图（几十万体素）的关键性能路径。
 */
function InstanceList({ marker, stride, geometryKind, configOpacity }) {
  const meshRef = useRef();

  const instances = useMemo(() => {
    const raw = marker.points || [];
    // stride=1 时跳过 filter 拷贝（几十万点的地图场景）
    const pts = stride === 1 ? raw : raw.filter((_, i) => i % stride === 0);
    const colors = marker.colors || [];
    // 无逐点颜色时所有实例共用一个 Color，避免几十万次 new THREE.Color
    const sharedColor = colors.length ? null : markerColor(marker, '#aaaaaa');
    const items = new Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      const perVertex = colors.length ? colors[i * stride] : null;
      items[i] = {
        pos: [pts[i].x || 0, pts[i].y || 0, pts[i].z || 0],
        color: perVertex && typeof perVertex.r === 'number'
          ? new THREE.Color(perVertex.r, perVertex.g, perVertex.b)
          : sharedColor,
      };
    }
    return items;
  }, [marker, stride]);

  // scale：CUBE_LIST/SPHERE_LIST 的 scale 是体素边长（单位立方/球）
  const s = marker.scale || {};
  const size = [s.x || 0.2, s.y || 0.2, s.z || 0.2];

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh || !instances.length) return;
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    instances.forEach((inst, i) => {
      dummy.position.set(inst.pos[0], inst.pos[1], inst.pos[2]);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, col.copy(inst.color));
    });
    mesh.count = instances.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [instances]);

  if (!instances.length) return null;

  const geomArgs = geometryKind === 'sphere' ? [size[0] / 2, 12, 10] : [size[0], size[1], size[2]];

  return (
    <instancedMesh
      key={`${instances.length}-${geometryKind}`}
      ref={meshRef}
      args={[null, null, instances.length]}
    >
      {geometryKind === 'sphere' ? <sphereGeometry args={geomArgs} /> : <boxGeometry args={geomArgs} />}
      <meshLambertMaterial transparent={configOpacity < 1} opacity={configOpacity} />
    </instancedMesh>
  );
}

/** 线类 marker：LINE_STRIP / LINE_LIST —— 按 stride 降采样 */
function LineMarker({ marker, stride, color, configOpacity }) {
  const attrRef = useRef();

  const positions = useMemo(() => {
    const pts = (marker.points || []).filter((_, i) => i % stride === 0);
    if (pts.length < 2) return null;
    const arr = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => {
      arr[i * 3] = p.x || 0;
      arr[i * 3 + 1] = p.y || 0;
      arr[i * 3 + 2] = p.z || 0;
    });
    return arr;
  }, [marker.points, stride]);

  if (!positions) return null;

  return (
    <lineSegments>
      <bufferGeometry>
        <bufferAttribute
          key={`line-${positions.length}`}
          ref={attrRef}
          attach="attributes-position"
          array={positions}
          itemSize={3}
          count={positions.length / 3}
        />
      </bufferGeometry>
      <lineBasicMaterial color={color} transparent={configOpacity < 1} opacity={configOpacity} />
    </lineSegments>
  );
}

/** POINTS marker */
function PointsMarker({ marker, stride, color, configOpacity, pointSize }) {
  const positions = useMemo(() => {
    const pts = (marker.points || []).filter((_, i) => i % stride === 0);
    const arr = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => {
      arr[i * 3] = p.x || 0;
      arr[i * 3 + 1] = p.y || 0;
      arr[i * 3 + 2] = p.z || 0;
    });
    return arr;
  }, [marker.points, stride]);

  if (!positions.length) return null;

  return (
    <points>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" array={positions} itemSize={3} count={positions.length / 3} />
      </bufferGeometry>
      <pointsMaterial color={color} size={pointSize} sizeAttenuation transparent={configOpacity < 1} opacity={configOpacity} />
    </points>
  );
}

/** 基础几何体 marker（CUBE / SPHERE / CYLINDER）：带 pose 与 scale 的单体 */
function PrimitiveMarker({ marker, color, configOpacity }) {
  const p = marker.pose?.position || { x: 0, y: 0, z: 0 };
  const q = marker.pose?.orientation || { x: 0, y: 0, z: 0, w: 1 };
  const s = marker.scale || { x: 0.2, y: 0.2, z: 0.2 };
  const quat = new THREE.Quaternion(q.x || 0, q.y || 0, q.z || 0, (q.w == null || q.w === 0) ? 1 : q.w);

  let geom = null;
  if (marker.type === MarkerType.CUBE) {
    geom = <boxGeometry args={[s.x || 0.2, s.y || 0.2, s.z || 0.2]} />;
  } else if (marker.type === MarkerType.SPHERE) {
    geom = <sphereGeometry args={[(s.x || 0.2) / 2, 16, 12]} />;
  } else if (marker.type === MarkerType.CYLINDER) {
    geom = <cylinderGeometry args={[(s.x || 0.2) / 2, (s.y || s.x || 0.2) / 2, s.z || 0.2, 16]} />;
  }
  if (!geom) return null;

  return (
    <mesh position={[p.x || 0, p.y || 0, p.z || 0]} quaternion={quat}>
      {geom}
      <meshLambertMaterial color={color} transparent={configOpacity < 1} opacity={configOpacity} />
    </mesh>
  );
}

/** ARROW marker：points 为空时用 pose 朝向 + scale 决定长度；points 成对时画首尾箭头 */
function ArrowMarker({ marker, color, configOpacity }) {
  const s = marker.scale || {};
  const shaftD = (s.x || 0.1);
  const headD = (s.y || shaftD * 1.8);
  const headL = (s.z || shaftD * 2.5);

  const segs = useMemo(() => {
    const pts = marker.points || [];
    if (pts.length >= 2) {
      const segs = [];
      for (let i = 0; i + 1 < pts.length; i += 2) segs.push([pts[i], pts[i + 1]]);
      return segs;
    }
    return null;
  }, [marker.points]);

  if (segs) {
    return (
      <group>
        {segs.map(([a, b], i) => <ArrowSegment key={i} a={a} b={b} color={color} shaftD={shaftD} headD={headD} headL={headL} opacity={configOpacity} />)}
      </group>
    );
  }

  const p = marker.pose?.position || { x: 0, y: 0, z: 0 };
  const q = marker.pose?.orientation || { x: 0, y: 0, z: 0, w: 1 };
  const quat = new THREE.Quaternion(q.x || 0, q.y || 0, q.z || 0, q.w ?? 1);
  const len = Math.max(s.x || 0, 0.3);
  return (
    <group position={[p.x || 0, p.y || 0, p.z || 0]} quaternion={quat}>
      <mesh position={[len / 2, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[shaftD / 2, shaftD / 2, len - headL, 12]} />
        <meshLambertMaterial color={color} transparent={configOpacity < 1} opacity={configOpacity} />
      </mesh>
      <mesh position={[len - headL / 2, 0, 0]} rotation={[0, 0, -Math.PI / 2]}>
        <coneGeometry args={[headD / 2, headL, 12]} />
        <meshLambertMaterial color={color} transparent={configOpacity < 1} opacity={configOpacity} />
      </mesh>
    </group>
  );
}

function ArrowSegment({ a, b, color, shaftD, headD, headL, opacity }) {
  const { pos, quat, len } = useMemo(() => {
    const va = new THREE.Vector3(a.x || 0, a.y || 0, a.z || 0);
    const vb = new THREE.Vector3(b.x || 0, b.y || 0, b.z || 0);
    const dir = vb.clone().sub(va);
    const len = Math.max(dir.length(), 1e-4);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.normalize());
    const mid = va.clone().add(vb).multiplyScalar(0.5);
    return { pos: mid, quat, len };
  }, [a, b]);

  const h = Math.min(headL, len * 0.5);
  return (
    <group position={pos} quaternion={quat}>
      <mesh rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[shaftD / 2, shaftD / 2, len - h, 10]} />
        <meshLambertMaterial color={color} transparent={opacity < 1} opacity={opacity} />
      </mesh>
      <mesh position={[len / 2 - h / 2, 0, 0]} rotation={[0, 0, -Math.PI / 2]}>
        <coneGeometry args={[headD / 2, h, 10]} />
        <meshLambertMaterial color={color} transparent={opacity < 1} opacity={opacity} />
      </mesh>
    </group>
  );
}

/** TRIANGLE_LIST marker：体数据渲染（暂用顶点点云近似） */
function TriangleListMarker({ marker, stride, color, configOpacity }) {
  const positions = useMemo(() => {
    const pts = (marker.points || []).filter((_, i) => i % (stride * 3) === 0);
    const arr = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => {
      arr[i * 3] = p.x || 0;
      arr[i * 3 + 1] = p.y || 0;
      arr[i * 3 + 2] = p.z || 0;
    });
    return arr;
  }, [marker.points, stride]);

  if (!positions.length) return null;
  return (
    <points>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" array={positions} itemSize={3} count={positions.length / 3} />
      </bufferGeometry>
      <pointsMaterial color={color} size={0.08} sizeAttenuation transparent={configOpacity < 1} opacity={configOpacity} />
    </points>
  );
}

/** 单个 marker 分发器 */
function MarkerView({ marker, config }) {
  const warnedRef = useRef(false);
  const stride = config?.stride?.__value__ ?? 1;
  const configOpacity = config?.opacity?.__value__ ?? 1;
  const showText = config?.show_text?.__value__ ?? true;
  const color = markerColor(marker, '#cccccc');
  const opacity = markerOpacity(marker, configOpacity);

  // action: 0=ADD/MODIFY（默认）2=DELETE 3=DELETEALL
  if (marker.action === 2 || marker.action === 3) return null;

  let content = null;
  switch (marker.type) {
    case MarkerType.CUBE_LIST:
      content = <InstanceList marker={marker} stride={stride} geometryKind="cube" configOpacity={opacity} />;
      break;
    case MarkerType.SPHERE_LIST:
      content = <InstanceList marker={marker} stride={stride} geometryKind="sphere" configOpacity={opacity} />;
      break;
    case MarkerType.LINE_STRIP:
    case MarkerType.LINE_LIST:
      content = <LineMarker marker={marker} stride={stride} color={color} configOpacity={opacity} />;
      break;
    case MarkerType.POINTS:
      content = <PointsMarker marker={marker} stride={stride} color={color} configOpacity={opacity} pointSize={marker.scale?.x || 0.05} />;
      break;
    case MarkerType.CUBE:
    case MarkerType.SPHERE:
    case MarkerType.CYLINDER:
      content = <PrimitiveMarker marker={marker} color={color} configOpacity={opacity} />;
      break;
    case MarkerType.ARROW:
      content = <ArrowMarker marker={marker} color={color} configOpacity={opacity} />;
      break;
    case MarkerType.TEXT_VIEW_FACING:
    case 10: // MESH 资源常不可用，退化为文本提示
      content = showText ? (
        <TextView text={marker.text || ''} position={marker.pose?.position} color={color} size={marker.scale?.z || 0.5} />
      ) : null;
      break;
    case MarkerType.TRIANGLE_LIST:
      content = <TriangleListMarker marker={marker} stride={stride} color={color} configOpacity={opacity} />;
      break;
    default:
      if (!warnedRef.current) {
        console.warn(`[MarkerArrayPlugin] Unsupported marker type: ${marker.type} (ns=${marker.ns})`);
        warnedRef.current = true;
      }
      return null;
  }

  return <group name={`marker-${marker.ns || ''}-${marker.id ?? ''}`}>{content}</group>;
}

function TextView({ text, position, color, size }) {
  const p = position || { x: 0, y: 0, z: 0 };
  return (
    <Text
      position={[p.x || 0, p.y || 0, (p.z || 0) + size * 0.7]}
      fontSize={size}
      color={color}
      anchorX="center"
      anchorY="middle"
    >
      {text}
    </Text>
  );
}

/** MarkerArray 主体：markers 数组逐个渲染 */
function MarkerArrayView({ data, config }) {
  const markers = useMemo(() => {
    if (Array.isArray(data?.markers)) return data.markers;
    if (data && typeof data.type === 'number') return [data]; // 单个 Marker
    return [];
  }, [data]);

  if (!markers.length) return null;

  return (
    <group>
      {markers.map((m, i) => (
        <MarkerView key={`${m.ns || 'ns'}-${m.id ?? i}-${i}`} marker={m} config={config} />
      ))}
    </group>
  );
}

export class MarkerArrayPlugin extends VisualizationPlugin {
  constructor() {
    super(
      'MarkerArray',
      [
        'visualization_msgs/MarkerArray',
        'visualization_msgs/msg/MarkerArray',
        'visualization_msgs/Marker',
        'visualization_msgs/msg/Marker',
      ],
      9,
      '1.0.0'
    );
  }

  render(topic, type, data, frameId, tfManager, config) {
    const displayConfig = config || MarkerArrayPlugin.getConfigTemplate();
    return (
      <TFWrapper frameId={frameId} tfManager={tfManager}>
        <MarkerArrayView data={data} config={displayConfig} />
      </TFWrapper>
    );
  }

  static getConfigTemplate() {
    return {
      opacity: { __value__: 1.0, __metadata__: { type: 'number', min: 0.05, max: 1, step: 0.05 } },
      stride: { __value__: 1, __metadata__: { type: 'enumerate', options: [1, 2, 4] } },
      show_text: { __value__: true, __metadata__: { type: 'boolean' } },
    };
  }
}

export default new MarkerArrayPlugin();
