/**
 * LocalMapService —— 本地 PCD 地图加载服务（单例）
 *
 * 数据源：用户通过 File 菜单选择的本地 .pcd 文件，或从目标主机文件服务
 * 拉取的 .pcd（经后端 /api/map/host 代理，同样不走 rosbridge）。
 *
 * 职责：
 * 1. 读取 File → ArrayBuffer，交给 pcdParse.worker 在 worker 线程解析
 *    （worker 创建失败时回退主线程解析）
 * 2. 持有点位数据 {positions, colors, count, fileName}，version 计数
 * 3. subscribe/notify：LocalMapOverlay 与 FileMenu 靠它刷新
 */

export class LocalMapService {
  constructor() {
    this.geometryData = null; // { positions: Float32Array, colors: Float32Array|null, count, fileName }
    this.visible = true;
    this.loading = false;
    this.version = 0;         // 数据/状态更新计数（供组件判断刷新）
    this._listeners = new Set();
    this._parseWorker = null; // 懒创建（null=未创建, false=创建失败回退主线程）
  }

  /** 订阅状态变化，返回取消订阅函数 */
  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _notify() {
    this._listeners.forEach(fn => {
      try { fn(this.getSnapshot()); } catch (e) { console.error('[LocalMap] 监听器错误:', e); }
    });
  }

  getSnapshot() {
    return {
      version: this.version,
      geometryData: this.geometryData,
      visible: this.visible,
      loading: this.loading,
    };
  }

  // 大 PCD 的解析在 worker 线程执行，主线程渲染循环不被阻塞
  _ensureParseWorker() {
    if (this._parseWorker !== null) {
      return this._parseWorker;
    }
    try {
      this._parseWorker = new Worker(new URL('./pcdParse.worker.js', import.meta.url));
    } catch (error) {
      console.warn('[LocalMap] ⚠️ 解析 Worker 创建失败，回退主线程解析:', error);
      this._parseWorker = false;
    }
    return this._parseWorker;
  }

  /** 主线程回退解析（worker 不可用时） */
  async _parseOnMainThread(buffer) {
    const { PCDLoader } = await import('three/examples/jsm/loaders/PCDLoader.js');
    const points = new PCDLoader().parse(buffer);
    const positionAttr = points.geometry.getAttribute('position');
    if (!positionAttr || positionAttr.count === 0) {
      throw new Error('PCD 中没有可用的点（缺少 x/y/z 字段或点数为 0）');
    }
    const colorAttr = points.geometry.getAttribute('color');
    return {
      positions: positionAttr.array.slice(),
      colors: colorAttr ? colorAttr.array.slice() : null,
      count: positionAttr.count,
    };
  }

  /**
   * 加载本地 .pcd 文件。成功后 visible 置 true 并通知订阅者。
   * @throws {Error} 扩展名不符或解析失败
   */
  async loadFile(file) {
    if (!file) return;
    if (!/\.pcd$/i.test(file.name)) {
      throw new Error(`不支持的文件类型: ${file.name}（仅支持 .pcd）`);
    }
    await this.loadBuffer(await file.arrayBuffer(), file.name);
  }

  /**
   * 解析并装载一段 PCD 原始字节（本地文件 / 目标主机拉取的地图共用入口）。
   * 成功后 visible 置 true 并通知订阅者。
   * @throws {Error} 解析失败
   */
  async loadBuffer(buffer, fileName) {
    this.loading = true;
    this._notify();
    try {
      const result = await this._parseBuffer(buffer);
      this.geometryData = { ...result, fileName };
      this.visible = true;
      console.log(`[LocalMap] ✅ 已加载 ${fileName}: ${result.count} 点`);
    } finally {
      this.loading = false;
      this.version++;
      this._notify();
    }
  }

  _parseBuffer(buffer) {
    const worker = this._ensureParseWorker();
    if (!worker) {
      return this._parseOnMainThread(buffer);
    }
    return new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        const { positions, colors, count, error } = e.data;
        if (error) {
          reject(new Error(error));
        } else {
          resolve({ positions, colors, count });
        }
      };
      worker.onerror = (e) => reject(new Error(e.message || 'PCD 解析 Worker 错误'));
      // transfer 零拷贝传入
      worker.postMessage({ buffer }, [buffer]);
    });
  }

  clear() {
    this.geometryData = null;
    this.version++;
    this._notify();
  }

  setVisible(v) {
    if (this.visible === v) return;
    this.visible = v;
    this.version++;
    this._notify();
  }
}

export const localMapService = new LocalMapService();
