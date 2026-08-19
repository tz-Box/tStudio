import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * TFWrapper 组件
 * 负责将子组件（可视化内容）根据 TF (Transform) 信息进行定位和定向。
 * @param {object} props
 * @param {string} props.frameId - 目标 TF Frame 的 ID。
 * @param {import('../../../services/TFManager').TFManager} props.tfManager - TF 管理器实例。
 * @param {React.ReactNode} props.children - 需要被包裹和变换的 React 子组件。
 */
function TFWrapper({ frameId, tfManager, children }) {
  const groupRef = useRef();
  const warnedFramesRef = useRef(new Set());

  useFrame(() => {
    if (groupRef.current) {
      // 我们假设场景的固定参考系是 'world' 或 'map'，这里需要根据实际情况确定
      // 在此示例中，我们获取相对于场景根（即固定参考系）的变换
      const fixedFrame = tfManager.getRootFrame(); // 假设 tfManager 提供了获取根节点的方法
      const transform = tfManager.getTransform(frameId, fixedFrame);
      if (transform) {
        const { position, quaternion } = transform;
        groupRef.current.position.set(position.x, position.y, position.z);
        groupRef.current.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
        groupRef.current.visible = true;
      } else if (!tfManager.frames || tfManager.frames.size === 0 || !tfManager.frames.has(frameId)) {
        // 场景中没有任何 TF（或该 frame 不在 TF 树中）：常见于纯全局规划器场景，
        // 消息 frame（如 'map'）即世界系，做 identity 回退，保持物体可见。
        groupRef.current.position.set(0, 0, 0);
        groupRef.current.quaternion.identity();
        groupRef.current.visible = true;
      } else {
        // frame 存在但与根不可达（TF 断树/多根），隐藏并警告一次（避免高频刷屏）
        if (!warnedFramesRef.current.has(frameId)) {
          console.warn(`Transform from ${fixedFrame} to ${frameId} not found (frame exists but unreachable).`);
          warnedFramesRef.current.add(frameId);
        }
        groupRef.current.visible = false;
      }
    }
  });

  return <group ref={groupRef}>{children}</group>;
}

export default TFWrapper;
