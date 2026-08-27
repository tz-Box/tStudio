/**
 * pcdParse.worker —— PCD 文件解析 Worker
 *
 * 大地图（数十 MB）的 PCD 解析在 worker 线程执行，主线程渲染循环不被阻塞。
 * 输入：{ buffer: ArrayBuffer }（transfer 零拷贝传入）
 * 输出：{ positions, colors, count }（typed array 以 transfer 零拷贝传回）
 *       或 { error: string }
 */

/* eslint-disable no-restricted-globals */
import { PCDLoader } from 'three/examples/jsm/loaders/PCDLoader.js';

self.onmessage = (e) => {
  const { buffer } = e.data;
  try {
    // parse 支持 ascii / binary / binary_compressed(LZF)
    const points = new PCDLoader().parse(buffer);
    const geometry = points.geometry;

    const positionAttr = geometry.getAttribute('position');
    if (!positionAttr || positionAttr.count === 0) {
      throw new Error('PCD 中没有可用的点（缺少 x/y/z 字段或点数为 0）');
    }
    const colorAttr = geometry.getAttribute('color');

    // 拷贝到紧凑数组：PCDLoader 的 attribute 可能是交错的 Float32BufferAttribute，
    // 拷贝成紧凑 typed array 才能安全 transfer 回主线程
    const positions = positionAttr.array.slice();
    const colors = colorAttr ? colorAttr.array.slice() : null;

    postMessage(
      { positions, colors, count: positionAttr.count },
      [positions.buffer, colors ? colors.buffer : undefined].filter(Boolean)
    );
  } catch (err) {
    postMessage({ error: err?.message || String(err) });
  }
};
