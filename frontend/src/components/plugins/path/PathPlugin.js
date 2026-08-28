import React, { useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { VisualizationPlugin } from '../base/VisualizationPlugin';
import TFWrapper from '../base/TFWrapper';
import { GLOBAL_ROUTE_TOPIC } from '../../../services/AppContext';

function PathLine({ data, config }) {
  const zOffset = config?.z_offset?.__value__ ?? 0;
  const lineWidth = config?.line_width?.__value__ ?? 4;
  const lineColor = config?.line_color?.__value__ ?? '#22cc44';

  // 三元组点数组（应用 z 视觉抬高，不修改原始数据）
  const points = useMemo(() => {
    const poses = data?.poses || [];
    if (!poses.length) return null;
    const pts = [];
    for (let i = 0; i < poses.length; i++) {
      const p = poses[i]?.pose?.position || poses[i]?.position || { x: 0, y: 0, z: 0 };
      pts.push([p.x || 0, p.y || 0, (p.z || 0) + zOffset]);
    }
    return pts;
  }, [data?.poses, zOffset]);

  if (!points || points.length < 2) return null;

  return (
    <group>
      {/* drei Line = Line2/LineMaterial，支持真正的像素宽度加粗（原生 linewidth 在 WebGL 无效） */}
      <Line points={points} color={lineColor} lineWidth={lineWidth} />
      {config?.show_points?.__value__ ? (
        <group>
          {points.map((p, i) => (
            <mesh key={i} position={new THREE.Vector3(p[0], p[1], p[2])}>
              <sphereGeometry args={[config?.point_size?.__value__ ?? 0.06, 10, 10]} />
              <meshStandardMaterial color={config?.point_color?.__value__ ?? '#ffaa00'} />
            </mesh>
          ))}
        </group>
      ) : null}
    </group>
  );
}

export class PathPlugin extends VisualizationPlugin {
  constructor() {
    super('Path', ["nav_msgs/Path", "nav_msgs/msg/Path"], 8, '1.0.0');
  }

  canHandle(topic, type, data) {
    const t = (type || '').replace('/msg/', '/');
    return t === 'nav_msgs/Path';
  }

  render(topic, type, data, frameId, tfManager, config) {
    // 无用户配置时按话题选默认模板：全局路径（服务拉取）橙色+拓扑点，订阅的规划路径绿色
    const displayConfig = config
      || (topic === GLOBAL_ROUTE_TOPIC ? PathPlugin.getGlobalRouteConfigTemplate() : PathPlugin.getConfigTemplate());
    return (
      <TFWrapper frameId={frameId} tfManager={tfManager}>
        <PathLine data={data} config={displayConfig} />
      </TFWrapper>
    );
  }

  static getConfigTemplate() {
    return {
      line_color: { __value__: '#22cc44', __metadata__: { type: 'color' } },
      line_width: { __value__: 4, __metadata__: { type: 'number', min: 1, max: 10, step: 1 } },
      z_offset: {
        __value__: 0,
        __metadata__: {
          type: 'number', min: 0, max: 2, step: 0.05,
          description: '路径视觉抬高（m）：默认 0=真实格心高度；如需浮在表面上方可调大',
        },
      },
      show_points: { __value__: false, __metadata__: { type: 'boolean' } },
      point_size: { __value__: 0.06, __metadata__: { type: 'number', min: 0.01, max: 1, step: 0.01 } },
      point_color: { __value__: '#ffaa00', __metadata__: { type: 'color' } },
    };
  }

  // 全局路径（/get_global_route 服务拉取的拓扑路线）默认样式：橙色线 + 显示拓扑点，
  // 与订阅的规划路径（绿色）视觉区分；用户在 Config Panel 添加该话题配置后可覆盖
  static getGlobalRouteConfigTemplate() {
    return {
      ...PathPlugin.getConfigTemplate(),
      line_color: { __value__: '#ff8800', __metadata__: { type: 'color' } },
      show_points: { __value__: true, __metadata__: { type: 'boolean' } },
    };
  }
}

export default new PathPlugin();
