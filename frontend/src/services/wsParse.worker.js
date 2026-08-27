// WebSocket 消息解析 worker：数 MB 的地图消息 JSON.parse 移出主线程，
// 避免阻塞渲染循环（TF/odom/路径等实时话题的绘制都在主线程 requestAnimationFrame 里）
/* eslint-disable no-restricted-globals */
self.onmessage = (e) => {
  const { text } = e.data;
  try {
    self.postMessage({ message: JSON.parse(text) });
  } catch (error) {
    self.postMessage({
      error: String(error),
      text: typeof text === 'string' && text.length > 200 ? `${text.slice(0, 200)}...` : text,
    });
  }
};
