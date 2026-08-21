# 方案：静态地图话题"收一帧即暂停订阅 + 定时轮询"

> 状态：**待实施**（2026-08-21 设计定稿，等上一轮性能优化验证通过后执行）
> 背景：`/occupied_map`、`/traversable_map` 为全局地图，内容基本不变，但规划器每 2 秒周期重发一帧（数 MB）。只要后端订阅着，这些重发帧就持续产生 rosbridge 传输 + 解析 + 指纹序列化开销。

## 已确认的现状（勿重复设计）

- 话题订阅本来就是按需的：前端点订阅 → `POST /api/topics/subscribe` → `ros_adapter.subscribe_topic`；连接时自动订阅的只有 `/tf`、`/tf_static`（`ros_adapter.py:81-87`）。
- `main.py` 的指纹去重是唯一挡住"内容未变的重发帧"再广播的机制，不能删；本方案落地后它只在每轮轮询帧到达时跑一次（30 秒一次），成本可忽略。

## 行为时序（目标）

订阅 → ROS 监听 ≤2s 收到首帧 → 广播 + 缓存 → **ROS 监听立即暂停（前端订阅状态不变）** → 空闲 30 秒零流量零 CPU → 轮询恢复监听 → 收帧（内容没变：指纹去重、不广播；变了：广播一次）→ 再暂停。

## 改动范围：仅 `backend/adapters/ros_adapter.py`

前端、`main.py`、`data_source_manager`、`api_topics.py` 全部不动。

### 1. 模块级常量 + 实例状态（`__init__`）

```python
STATIC_TOPICS = {'/occupied_map', '/traversable_map'}
STATIC_POLL_INTERVAL = 30.0  # 轮询周期（秒）
STATIC_POLL_TIMEOUT = 10.0   # 恢复订阅后未收到帧的兜底暂停时间（秒）
```

`__init__` 增加：`self._poll_deadlines = {}`（topic → 兜底截止时刻）、`self.static_poll_task = None`。

### 2. 抽出 `_create_listener(topic, message_type)`

从 `subscribe_topic`（约 169-212 行）抽出"创建 roslibpy.Topic + 绑定回调 + 登记 `self.listeners`"，订阅与轮询恢复共用。

### 3. `message_handler` 加暂停钩子（约 181-184 行）

消息送达后，若 `topic in STATIC_TOPICS`，用 `run_coroutine_threadsafe` 把 `_pause_static_topic(topic)` 调度到主循环（回调跑在 roslibpy 线程）。暂停只删 `self.listeners` 条目并 `listener.unsubscribe()`，**保留 `self.subscribed_topics` 记录**——`get_connection_status` 继续向前端报告"已订阅"。

### 4. 新增 `_pause_static_topic` / `_resume_static_topic`

- pause：如上，顺带清 `_poll_deadlines`。
- resume：`message_type` 直接取自 `self.subscribed_topics`（不查 rosapi），调 `_create_listener`，写 `_poll_deadlines[topic] = loop.time() + STATIC_POLL_TIMEOUT`。

### 5. 轮询任务 `_static_topics_poll_loop`

生命周期仿照 `_start/_stop_batch_update_task`（`base_adapter.py:49-63`）。每 30 秒一轮：

1. 兜底：已恢复但超过 `STATIC_POLL_TIMEOUT` 仍无帧 → 强制暂停（防发布端停发导致订阅悬挂）；
2. 恢复：在 `subscribed_topics` 中、当前无 listener 的静态话题 → `_resume_static_topic`。

`connect()` 启动该任务；`disconnect()` 与 `_disconnect_impl()` 停止任务，并在清理 listener 后 `self.subscribed_topics.clear()`（旧行为等价：以前所有话题都有 listener、断开时经 unsubscribe 自然清空；暂停中的静态话题没有 listener，需显式清）。

### 6. 退订路径补充

前端退订静态话题时它可能处于暂停态（无 listener）：`unsubscribe_topic` 需补"暂停中也算已订阅"分支——`topic in self.subscribed_topics` 时删除记录并返回 True。

## 验证

1. 逻辑测试（临时脚本，不入库）：stub `roslibpy.Topic`/`Ros`，驱动 `_static_topics_poll_loop`/`_pause`/`_resume` 断言状态迁移。
2. 端到端：连真实规划器，订阅地图后后端日志出现"paused"字样；空闲期后端 CPU/流量归零；地图正常显示；路径/TF/odom 不受影响。

## 备选方案（当时讨论过，未采用）

- **stamp 早退**：保持订阅，算指纹前比对 `header.stamp` 短路。改动最小，但每 2 秒重发帧的传输+解析仍在。
- **规划器侧 latch/transient_local + 只发一次**：根治但需改规划器；ROS2 下 rosbridge 对 `transient_local` 支持不稳，需保留低频兜底重发。
