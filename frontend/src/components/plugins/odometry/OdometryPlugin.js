import React, { useMemo, useRef, useLayoutEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { VisualizationPlugin } from '../base/VisualizationPlugin';
import TFWrapper from '../base/TFWrapper';

// 轨迹缓存：topic -> { points: Float32Array 可增长数组, count }
// 模块级保存，消息重渲染不清空；插件实例销毁时由 destroyTraces 清理
const traceStore = new Map();

function destroyTraces() {
  traceStore.clear();
}

/**
 * 机器人体：box + 前向箭头，按 Odometry 消息的位姿与姿态更新。
 * 位姿在消息 header.frame_id 坐标系下，由外层 TFWrapper 变换到世界系。
 */
function RobotBody({ data, config }) {
  const groupRef = useRef();
  const bodyColor = config?.body_color?.__value__ ?? '#4488ff';

  const pose = useMemo(() => {
    const p = data?.pose?.pose;
    if (!p) return null;
    return {
      position: p.position || { x: 0, y: 0, z: 0 },
      orientation: p.orientation || { x: 0, y: 0, z: 0, w: 1 },
    };
  }, [data]);

  useFrame(() => {
    const g = groupRef.current;
    if (!g || !pose) return;
    g.position.set(pose.position.x || 0, pose.position.y || 0, pose.position.z || 0);
    const q = pose.orientation;
    g.quaternion.set(q.x || 0, q.y || 0, q.z || 0, (q.w == null || q.w === 0) ? 1 : q.w);
  });

  if (!pose) return null;

  return (
    <group ref={groupRef}>
      {/* 主体：0.4 x 0.3 x 0.15（Go2 量级） */}
      <mesh>
        <boxGeometry args={[0.4, 0.3, 0.15]} />
        <meshStandardMaterial color={bodyColor} />
      </mesh>
      {/* 前向指示箭头（+X 方向） */}
      <mesh position={[0.32, 0, 0]} rotation={[0, -Math.PI / 2, 0]}>
        <coneGeometry args={[0.06, 0.18, 12]} />
        <meshStandardMaterial color="#ffffff" />
      </mesh>
    </group>
  );
}

/**
 * 历史轨迹尾巴：每条 Odometry 消息累积一个点，
 * 固定容量环形缓冲，用预分配 Float32Array + count 更新，避免重建 geometry。
 */
function TraceLine({ topic, data, config }) {
  const attrRef = useRef();
  const maxLen = Math.min(Math.max(config?.trace_length?.__value__ ?? 500, 10), 2000);
  const traceColor = config?.trace_color?.__value__ ?? '#88ccff';

  // 初始化/获取该 topic 的轨迹缓冲
  const buffer = useMemo(() => {
    let t = traceStore.get(topic);
    if (!t || t.points.length < maxLen * 3) {
      const points = new Float32Array(maxLen * 3);
      let count = 0;
      if (t) {
        // 容量变化时保留已有数据
        count = Math.min(t.count, maxLen);
        points.set(t.points.subarray(0, count * 3));
      }
      t = { points, count };
      traceStore.set(topic, t);
    }
    return t;
  }, [topic, maxLen]);

  // 追加当前位姿点
  useMemo(() => {
    const p = data?.pose?.pose?.position;
    if (!p) return;
    const { points, count } = buffer;
    // 跳过与上一点几乎相同的位置（<1cm，静止时避免堆积）
    if (count > 0) {
      const li = (count - 1) * 3;
      const dx = (p.x || 0) - points[li];
      const dy = (p.y || 0) - points[li + 1];
      if (dx * dx + dy * dy < 1e-4) return;
    }
    if (count >= maxLen) {
      // 环形：左移一格（简单起见，O(n) 低频操作可接受）
      points.copyWithin(0, 3, maxLen * 3);
      buffer.count = maxLen - 1;
    }
    const i = buffer.count * 3;
    points[i] = p.x || 0;
    points[i + 1] = p.y || 0;
    points[i + 2] = p.z || 0;
    buffer.count += 1;
  }, [data, buffer, maxLen]);

  useLayoutEffect(() => {
    if (attrRef.current) {
      attrRef.current.needsUpdate = true;
      // 更新绘制范围（geometry.setDrawRange 经 attribute count）
      attrRef.current.count = buffer.count;
    }
  }, [data, buffer]);

  if (!buffer.count) return null;

  return (
    <line>
      <bufferGeometry key={`trace-geom-${maxLen}`}>
        <bufferAttribute
          ref={attrRef}
          attach="attributes-position"
          array={buffer.points}
          itemSize={3}
          count={buffer.count}
        />
      </bufferGeometry>
      <lineBasicMaterial color={traceColor} />
    </line>
  );
}

function OdometryView({ data, topic, config }) {
  const showTrace = config?.show_trace?.__value__ ?? true;
  return (
    <group>
      {showTrace && <TraceLine topic={topic} data={data} config={config} />}
      <RobotBody data={data} config={config} />
    </group>
  );
}

export class OdometryPlugin extends VisualizationPlugin {
  constructor() {
    super('Odometry', ['nav_msgs/Odometry', 'nav_msgs/msg/Odometry'], 7, '1.0.0');
  }

  // Odometry 的参考系在消息 header（如 camera_init / odom），位置在 pose.pose
  getFrameId(data) {
    return data?.header?.frame_id || 'world';
  }

  render(topic, type, data, frameId, tfManager, config) {
    const displayConfig = config || OdometryPlugin.getConfigTemplate();
    return (
      <TFWrapper frameId={frameId} tfManager={tfManager}>
        <OdometryView data={data} topic={topic} config={displayConfig} />
      </TFWrapper>
    );
  }

  static getConfigTemplate() {
    return {
      body_color: { __value__: '#4488ff', __metadata__: { type: 'color' } },
      show_trace: { __value__: true, __metadata__: { type: 'boolean' } },
      trace_color: { __value__: '#88ccff', __metadata__: { type: 'color' } },
      trace_length: { __value__: 500, __metadata__: { type: 'number', min: 10, max: 2000, step: 10 } },
    };
  }
}

export default new OdometryPlugin();
export { destroyTraces };
