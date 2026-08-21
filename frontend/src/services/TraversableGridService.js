/**
 * TraversableGridService —— 可通行体素网格索引与射线吸附
 *
 * 数据源：/traversable_map (visualization_msgs/MarkerArray, CUBE_LIST)
 * 规划器把每个可通行格发布为 0.2m 立方体，points 即格心世界坐标。
 *
 * 职责：
 * 1. 解析 MarkerArray 建立体素集合（0.2m 格，key = ix,iy,iz）
 * 2. 提供 raycast(origin, dir)：射线步进求交，返回第一个命中格的格心
 *    —— 点击自动吸附到真实可通行格，多楼层/楼梯面皆可命中
 * 3. 提供 pickColumn(x, y, zHint)：取 (x,y) 列上最接近 zHint 的格（兜底）
 */

const VOXEL_SIZE = 0.2; // 与 Pcd2OctomapConverter 分辨率一致（pcd2octomap_converter.h:95）

// 数值体素 key：三轴各 17bit（±65536 格 = ±13km@0.2m），整体 < 2^53 浮点精确整数。
// 比字符串 key（`${ix},${iy},${iz}`）省去几十万次字符串分配
const AXIS_SPAN = 1 << 17;
const AXIS_OFFSET = AXIS_SPAN >> 1;
const vkey = (ix, iy, iz) =>
  (ix + AXIS_OFFSET) * AXIS_SPAN * AXIS_SPAN +
  (iy + AXIS_OFFSET) * AXIS_SPAN +
  (iz + AXIS_OFFSET);

export class TraversableGridService {
  constructor() {
    this.voxels = new Set();      // "ix,iy,iz" -> true
    this.minZ = Infinity;
    this.maxZ = -Infinity;
    this.voxelCount = 0;
    this.version = 0;             // 数据更新计数（供组件判断刷新）
    this._lastStamp = null;
  }

  /** 从 /traversable_map MarkerArray 消息重建体素集合 */
  updateFromMarkerArray(msg) {
    if (!msg || !Array.isArray(msg.markers)) return;
    const stamp = msg.markers[0]?.header?.stamp;
    const stampKey = stamp ? `${stamp.sec}.${stamp.nanosec ?? stamp.nsec ?? 0}` : null;
    if (stampKey && stampKey === this._lastStamp) return; // 同帧去重（2s 周期重发）
    this._lastStamp = stampKey;

    const next = new Set();
    let minZ = Infinity, maxZ = -Infinity;
    let count = 0;
    for (const marker of msg.markers) {
      if (marker.type !== 6 && marker.type !== 7) continue; // CUBE_LIST=6 / SPHERE_LIST=7
      const pts = marker.points || [];
      for (let i = 0; i < pts.length; i++) {
        const ix = Math.floor(pts[i].x / VOXEL_SIZE);
        const iy = Math.floor(pts[i].y / VOXEL_SIZE);
        const iz = Math.floor(pts[i].z / VOXEL_SIZE);
        next.add(vkey(ix, iy, iz));
        count++;
        if (pts[i].z < minZ) minZ = pts[i].z;
        if (pts[i].z > maxZ) maxZ = pts[i].z;
      }
    }
    if (!count) return;
    this.voxels = next;
    this.minZ = minZ;
    this.maxZ = maxZ;
    this.voxelCount = count;
    this.version++;
  }

  hasData() {
    return this.voxelCount > 0;
  }

  _has(ix, iy, iz) {
    return this.voxels.has(vkey(ix, iy, iz));
  }

  /** 格心世界坐标 */
  _center(ix, iy, iz) {
    return { x: (ix + 0.5) * VOXEL_SIZE, y: (iy + 0.5) * VOXEL_SIZE, z: (iz + 0.5) * VOXEL_SIZE };
  }

  /**
   * 射线求交：从 origin 沿 dir 步进（DDA），返回第一个可通行格。
   * @returns {{x,y,z}|null} 命中格的格心坐标
   */
  raycast(origin, dir, maxDist = 80) {
    if (!this.hasData()) return null;
    // 归一化方向
    const len = Math.hypot(dir.x, dir.y, dir.z);
    if (len < 1e-9) return null;
    const dx = dir.x / len, dy = dir.y / len, dz = dir.z / len;

    // Amanatides & Woo DDA：初始化
    let ix = Math.floor(origin.x / VOXEL_SIZE);
    let iy = Math.floor(origin.y / VOXEL_SIZE);
    let iz = Math.floor(origin.z / VOXEL_SIZE);
    const stepX = dx > 0 ? 1 : -1;
    const stepY = dy > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const tDeltaX = dx !== 0 ? Math.abs(VOXEL_SIZE / dx) : Infinity;
    const tDeltaY = dy !== 0 ? Math.abs(VOXEL_SIZE / dy) : Infinity;
    const tDeltaZ = dz !== 0 ? Math.abs(VOXEL_SIZE / dz) : Infinity;
    const nextBoundaryX = (ix + (stepX > 0 ? 1 : 0)) * VOXEL_SIZE;
    const nextBoundaryY = (iy + (stepY > 0 ? 1 : 0)) * VOXEL_SIZE;
    const nextBoundaryZ = (iz + (stepZ > 0 ? 1 : 0)) * VOXEL_SIZE;
    let tMaxX = dx !== 0 ? (nextBoundaryX - origin.x) / dx : Infinity;
    let tMaxY = dy !== 0 ? (nextBoundaryY - origin.y) / dy : Infinity;
    let tMaxZ = dz !== 0 ? (nextBoundaryZ - origin.z) / dz : Infinity;

    let t = 0;
    let guard = 0;
    const maxSteps = Math.ceil(maxDist / VOXEL_SIZE) * 3 + 10;
    while (t <= maxDist && guard++ < maxSteps) {
      // 检查当前格（起始格也检查）
      if (this._has(ix, iy, iz)) return this._center(ix, iy, iz);
      // 步进到下一格
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        ix += stepX; t = tMaxX; tMaxX += tDeltaX;
      } else if (tMaxY < tMaxZ) {
        iy += stepY; t = tMaxY; tMaxY += tDeltaY;
      } else {
        iz += stepZ; t = tMaxZ; tMaxZ += tDeltaZ;
      }
    }
    return null;
  }

  /**
   * 列拾取兜底：给定 (x, y)，取列上最接近 zHint 的可通行格。
   * 3D 拾取被完全遮挡时的备选路径。
   * @returns {{x,y,z}|null}
   */
  pickColumn(x, y, zHint = 0) {
    if (!this.hasData()) return null;
    const ix = Math.floor(x / VOXEL_SIZE);
    const iy = Math.floor(y / VOXEL_SIZE);
    // z 范围格数有限（按 [minZ, maxZ]），直接扫描整列
    const izMin = Math.floor(this.minZ / VOXEL_SIZE);
    const izMax = Math.floor(this.maxZ / VOXEL_SIZE);
    let best = null;
    let bestDz = Infinity;
    for (let iz = izMin; iz <= izMax; iz++) {
      if (!this._has(ix, iy, iz)) continue;
      const dz = Math.abs((iz + 0.5) * VOXEL_SIZE - zHint);
      if (dz < bestDz) { bestDz = dz; best = this._center(ix, iy, iz); }
    }
    return best;
  }
}

// 模块级单例
export const traversableGrid = new TraversableGridService();
export default traversableGrid;
