const BASE_URL = 'http://localhost:3500/api';

class ApiService {
  static async request(endpoint, options = {}) {
    const url = `${BASE_URL}${endpoint}`;
    const config = {
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
      ...options,
    };

    if (config.body && typeof config.body === 'object') {
      config.body = JSON.stringify(config.body);
    }

    const response = await fetch(url, config);
    
    if (!response.ok) {
      const error = await response.text();
      throw new Error(`HTTP ${response.status}: ${error}`);
    }

    return response.json();
  }

  static async getAdapters() {
    return this.request('/adapters');
  }

  static async connect(adapter, config) {
    return this.request('/connection/connect', {
      method: 'POST',
      body: { adapter, config },
    });
  }

  static async disconnect() {
    return this.request('/connection/disconnect', {
      method: 'POST',
    });
  }

  static async getConnectionStatus() {
    return this.request('/connection/status');
  }

  static async getTopics() {
    return this.request('/topics');
  }

  static async subscribeTopic(topic, messageType) {
    return this.request('/topics/subscribe', {
      method: 'POST',
      body: { topic, message_type: messageType },
    });
  }

  static async unsubscribeTopic(topic) {
    return this.request(`/topics/unsubscribe?topic=${encodeURIComponent(topic)}`, {
      method: 'POST',
    });
  }

  /**
   * 调用目标主机上的 ROS 服务（经当前连接的 rosbridge）
   * @returns {Promise<{service: string, result: Object}>} result 为服务原始响应字段
   * @throws {Error} 未连接 / 服务调用失败（detail 信息）
   */
  static async callService(service, serviceType, args = {}) {
    return this.request('/service/call', {
      method: 'POST',
      body: { service, service_type: serviceType, args },
    });
  }

  /**
   * 从目标主机文件服务拉取 .pcd 地图（后端代理，返回原始字节）。
   * request() 强制按 JSON 解析，此处二进制响应需单独走 fetch。
   * @param {number} [rateMbps] 下载限速 MB/s（默认后端 8；WiFi 下防止挤占 rosbridge 带宽；0=不限速）
   * @returns {Promise<{buffer: ArrayBuffer, fileName: string}>}
   * @throws {Error} 网络失败或后端返回的错误信息（detail）
   */
  static async fetchHostMap({ host, port, path, rateMbps }) {
    const params = new URLSearchParams({ port: String(port), path });
    if (host) params.set('host', host); // 留空则由后端从 rosbridge 连接推断目标主机
    if (rateMbps !== undefined && rateMbps !== null) params.set('rate_mbps', String(rateMbps));
    const response = await fetch(`${BASE_URL}/map/host?${params}`);

    if (!response.ok) {
      const text = await response.text();
      let detail = text;
      try { detail = JSON.parse(text).detail || text; } catch { /* 非 JSON 错误体，原样返回 */ }
      throw new Error(detail || `HTTP ${response.status}`);
    }

    const buffer = await response.arrayBuffer();
    // 后端对文件名做了 percent-encode（ASCII 名字编码后不变），统一解码还原
    const rawName = response.headers.get('X-File-Name');
    let fileName = path.split('/').filter(Boolean).pop() || 'host_map.pcd';
    if (rawName) {
      try { fileName = decodeURIComponent(rawName); } catch { fileName = rawName; }
    }
    return { buffer, fileName };
  }
}

export default ApiService;