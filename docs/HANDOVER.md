# tStudio × tz_patrol_local_planner 适配交接文档

> 更新日期：2026-08-18
> 涉及仓库：
> - `~/hh/tStudio`（Web 可视化工具：React 前端 + FastAPI 后端）
> - `~/hh/s10/tz_patrol_local_planner-main`（ROS2 Humble 导航算法：OctoPlanner3D 全局规划器 + SCAN-Planner 局部规划器）

---

## 1. 项目概述

将导航算法的**全局地图、机器人位姿、全局规划起终点设置**接入 tStudio Web 界面，替代 RViz 完成以下工作流：

```
浏览器 (tStudio :3000)
  ├─ 显示全局地图（/occupied_map、/traversable_map 体素）
  ├─ 显示机器人实时位姿与轨迹（/fastlio/odom）
  ├─ 点击地图设置起点/终点（→ /initialpose、/goal_pose、/clicked_point）
  └─ 显示规划路径（/planned_path、/smoothed_path）
```

## 2. 系统架构与部署拓扑

```
┌──────── 机器人工控机 (ROS2 Humble) ────────┐    ┌──────── 操作电脑 ──────────┐
│ 导航算法 (bringup.launch.py)                │    │ tStudio 后端  :3500        │
│   ├─ octo_planner_rviz_node（全局规划+地图） │    │ tStudio 前端  :3000        │
│   └─ scan_planner_node（局部规划）           │    │   └─ 浏览器 localhost:3000 │
│ FAST-LIO（/fastlio/odom 定位）              │    └───────────────────────────┘
│ rosbridge_server  :9090  ◄─────── tStudio 后端主动连接（工控机 IP:9090）
└────────────────────────────────────────────┘
```

**数据流（上行 ROS→前端）**：rosbridge 话题消息 → tStudio 后端 ROSAdapter → 插件流水线 → 30Hz 批处理 → WebSocket → 前端 AppContext 分发 → 可视化插件渲染。

**数据流（下行 前端→ROS）**：前端工具点击 → WS `tool_event` → 后端 `ROSAdapter.publish_tool_event` → rosbridge 发布（nav_goal→PoseStamped、set_start_pose→PoseWithCovarianceStamped、clicked_point→PointStamped、add_mission_point→PoseArray）。

## 3. 功能清单

### 已实现 ✅

| 功能 | 实现 | 关键文件 |
|---|---|---|
| 全局地图显示 | MarkerArrayPlugin：支持 MarkerArray/单 Marker，CUBE_LIST 走 InstancedMesh 单 draw call（几十万体素），另有 SPHERE_LIST/LINE_STRIP/LINE_LIST/POINTS/ARROW/TEXT 等 | `frontend/src/components/plugins/marker/MarkerArrayPlugin.js` |
| 机器人实时位姿 | OdometryPlugin：box 车体 + 朝向箭头 + 轨迹尾巴（环形缓冲、静止去重），经 TFWrapper 对齐 map 系 | `frontend/src/components/plugins/odometry/OdometryPlugin.js` |
| 无 TF 场景渲染 | TFWrapper 找不到变换时 identity 回退（纯全局规划器无 TF 发布者，否则物体全部隐藏）；断树警告每 frame 只报一次 | `frontend/src/components/plugins/base/TFWrapper.js` |
| 起点设置 | Set Start Pose 工具：拖拽定向 → `/initialpose`（PoseWithCovarianceStamped，零协方差） | 后端 `ros_adapter.py`；前端 ToolsPanel/ToolProperties |
| 终点设置 | 复用 2D Nav Goal 工具 → `/goal_pose`（PoseStamped），默认话题即规划器订阅话题 | 原有功能，零改动 |
| clicked_point 发布 | Publish Point 工具：单击即发 `/clicked_point`（PointStamped），**发布一次自动切回 interact**；工具栏显示交替提示（▶Start/▶Goal）+ 重置按钮 | 后端 `ros_adapter.py`；Scene3DPlugin/ToolsPanel |
| 多高度起终点 | **体素吸附**：订阅 `/traversable_map` 建可通行格索引，鼠标射线 DDA 求交取真实格心 z → 跨楼层/楼梯点击即中、算法零吸附 | `frontend/src/services/TraversableGridService.js`；Scene3DPlugin PointerInteractor |
| 吸附悬停预览 | 点类工具激活时，鼠标位置显示黄色吸附方块（snapPreview） | AppContext/Scene3D |

### 已实现后回退 🔙（勿重复实现）

| 功能 | 回退原因 |
|---|---|
| MarkerArrayPlugin `z_clip_max` 高度剖切 | 用户要求回退（路径埋在可通行层里的问题另寻方案） |
| TF 状态节流 + TopicRenderer memo + TFManager 就地更新（三处性能优化） | 用户要求回退，保持原渲染行为 |

## 4. 代码改动清单

### 新建文件

| 文件 | 说明 |
|---|---|
| `frontend/src/components/plugins/marker/MarkerArrayPlugin.js` | 地图可视化插件（自动发现，无需注册） |
| `frontend/src/components/plugins/odometry/OdometryPlugin.js` | 机器人位姿插件 |
| `frontend/src/services/TraversableGridService.js` | 可通行体素索引 + DDA 射线吸附（模块级单例） |

### 修改文件

| 文件 | 改动 |
|---|---|
| `backend/adapters/ros_adapter.py` | `publish_tool_event` 新增 `set_start_pose`（PoseWithCovarianceStamped）与 `clicked_point`（PointStamped）分支；`_get_ros_message_type` 对应映射 |
| `frontend/src/components/plugins/base/TFWrapper.js` | 无 TF identity 回退 + 警告去重 |
| `frontend/src/services/AppContext.js` | startPoses/clickedPoints/clickedPointNext/snapPreview 状态；publishStartPoses/publishClickedPoint/resetClickedPointCycle；`/traversable_map` 进 TraversableGridService |
| `frontend/src/ui-plugins/core/Scene3DPlugin.js` | PointerInteractor：getPlanePoint 升级为体素射线求交（列拾取/平面兜底）；set_start_pose 拖拽；clicked_point 单击即发+自动切回 |
| `frontend/src/components/Scene3D.js` | startPoses（绿）/clickedPoints（绿红球）/snapPreview 渲染 |
| `frontend/src/ui-plugins/core/ToolsPanel.js` | Set Start Pose、Publish Point 按钮组 + 交替提示 |
| `frontend/src/ui-plugins/core/ToolProperties.js` | 新工具的 publish_topic 属性框 |
| `backend/main.py` / `app_state.py` / `api/*` | 内容指纹去重 + 话题最近一帧缓存（`last_messages`）+ 新 WS 客户端重放（详见 §9） |
| `backend/core/data_source_manager.py` | connection_status 携带 subscribed_topics（ros_adapter 补记订阅清单），前端刷新后可恢复订阅集合 |

> 完整实施计划见 `~/.claude/plans/radiant-hatching-thacker.md`。

## 5. 运行部署

### 工控机侧（3 件事）

```bash
# 1. rosbridge（装一次）
sudo apt install ros-humble-rosbridge-server
ros2 launch rosbridge_server rosbridge_websocket_launch.xml

# 2. 改路径后编译（bringup.launch.py:57-61 的 OCTO_* 三个绝对路径改为工控机实际路径）
cd ~/tz_patrol_local_planner-main && colcon build --symlink-install

# 3. 启动导航（两个 RViz 关掉，用 Web 看）
source install/setup.bash
ros2 launch scan_planner bringup.launch.py use_local_rviz:=false use_global_rviz:=false
```

### 操作电脑侧

```bash
cd ~/hh/tStudio && make dev     # 后端 :3500 + 前端 :3000
```

### 浏览器操作流

1. Controls 面板 → ROS Bridge → 填工控机 IP:9090 → 连接
2. Topic 面板订阅：`/occupied_map`、`/traversable_map`（**吸附索引必需**）、`/smoothed_path`、`/fastlio/odom`、（可选 `/start_marker`、`/goal_marker` 看算法吸附后的真实点）
3. 图钉按钮（Publish Point）→ 地图点第一下=起点 → 再点图钉 → 点第二下=终点 → 规划器自动规划
4. 或：Set Start Pose（绿）/ 2D Nav Goal 拖拽 → Publish
5. （可选）看原始 PCD 点云地图：File → Load PCD from Host...（见下节）
6. （可选）显示当前执行的全局路径（拓扑点）：话题管理面板 → **获取全局路径**（可勾选"自动刷新(5s)"）。链路：前端 `POST /api/service/call` → 后端 `ROSAdapter.call_service`（roslibpy）→ 工控机 `/get_global_route`（`tron1_bridge_ros2/srv/GetGlobalRoute`）→ 返回 `nav_msgs/msg/Path` 注入伪话题 `/global_route` → PathPlugin 渲染（含 TF map 系对齐）。服务 `success=false`（无执行中路径）时自动清空显示。通用服务调用接口见 `backend/api/api_service.py`。

### 目标主机 PCD 地图文件服务

地图 .pcd 留在工控机上即可显示，无需拷到操作电脑。工控机侧用 Python 标准库起一个文件服务（零安装）：

```bash
# 在工控机上执行；端口 8080 可换，目录指向地图所在目录
python3 -m http.server 8080 --directory /home/xxx/maps
```

操作电脑浏览器：**File → Load PCD from Host...** → Host 自动预填 rosbridge 连接的工控机 IP（可改）、Port 默认 8080、Path 填相对文件服务根目录的路径（如 `global_map.pcd`）→ Load。

链路：浏览器 → 后端 `GET /api/map/host` 代理（`backend/api/api_map.py`，规避浏览器直连的 CORS 限制，host 缺省取 rosbridge 连接配置）→ 工控机 http.server → 原始二进制回传 → 前端 worker 线程解析（复用本地导入的 `LocalMapService`/`pcdParse.worker` 管线）→ LocalMapOverlay 叠加显示（与本地导入共用 Show/Hide/Clear）。测试：`backend/tests/test_api_map.py`。

**下载限速**：HTTP 拉地图与 rosbridge 共享工控机↔操作电脑链路（尤其 WiFi），不限速会把带宽挤干导致 /tf 等实时话题断流。代理默认限速 **8 MB/s**（`rate_mbps` 参数，弹窗中可改，0=不限速）——大地图多花几秒，话题不断流。

## 6. 关键设计说明（算法侧 z 值语义）

**三个下发通道**（`octo_planner_rviz_node.cpp`）：

| 通道 | 消息类型 | z=0 时 | z≠0 时 | 状态机 |
|---|---|---|---|---|
| `/initialpose` | PoseWithCovarianceStamped | 兜底 0.3（start_z） | 透传 | 独立 |
| `/goal_pose` | PoseStamped | 兜底 0.3（goal_z） | 透传 | 独立 |
| `/clicked_point` | PointStamped | **透传 0** | 透传 | 交替（设起点**会清终点**！） |

**吸附规则**（`global_planner.cpp: findNearestFreeCell`）：Chebyshev 壳层扩张，半径 12 格（2.4m），**同层 xy 优先**——z=0 的点永远先吸附到一楼，靠 z 兜底参数无法跨楼层。

**结论**：多高度唯一可靠方式是前端发真实 z（本项目的体素吸附方案）；`start_z`/`goal_z` 参数无动态回调，`ros2 param set` 不生效。

**规划器可通行格** = 自由体素 + 下方有地面支撑 + 半径 0.25m 球内（本层及以上）无碰撞；楼梯踏面上方格天然可通行，跨层由 26 邻接 A* 完成。

## 7. 已知问题与坑

1. **规划失败无可靠信号**：失败时 `/smoothed_path` 不清空（重发旧路径）、无 status 话题；printf 错误只上 stdout 不上 /rosout。前端无法可靠区分"本次失败"——最可靠的判据是比对 `/goal_marker`（snapped 值）与下发点。**建议后续给节点加 /plan_status 话题 + 失败时清空路径/marker**。
2. **clicked_point 交替状态机**：设起点会清空终点，必须成对点击（前端已做成"一次点击一次激活"匹配此逻辑）。
3. **地图数据量**：48MB PCD → 0.2m 八叉树，`/traversable_map` 单帧数 MB；前端 JSON.parse 会阻塞主线程数百 ms。缓解：插件 stride 配置 2/4；规划器每 2s 周期重发（内容不变），后续可在后端做变更检测跳过重发。
4. **后端日志噪音**：`get_available_topics` 对每个话题做 N+1 类型查询，工控机大量自定义话题查询失败会刷屏（如 /EXCEPTION_NOTIFICATION 等）；话题列表加载慢。可优化：直接用 rosapi/topics 响应里的 types 数组。
5. **路径显示可能延迟**：高频话题（TF/odom）触发全量重渲染，路径排到渲染队列末尾（此前尝试的三处优化已按用户要求回退，若再次需要可参考 git 历史/对话记录）。
6. **前端 `localhost` 硬编码**：WebSocketManager.js / ApiService.js 写死 localhost，仅 ParameterService 支持 env 覆盖——当前"后端跑在操作电脑"的部署不受影响；若要"后端也跑工控机、浏览器远程访问"需改这两处。
7. **规划器旧版遗留**：MockAdapter 的 `/markers` 演示话题可离线验证 MarkerArrayPlugin（无需 ROS）。
8. 规划器成功日志 `Published paths: /planned_path (raw A*) = N poses` 走 /rosout（可订阅观察）；stdout 的 `Start snapped to free cell` 等 printf 前端不可见。

## 8. 验证记录

- 前端 `react-scripts build` 通过（warnings 为原有 lint/警告，无害）
- 后端 pytest 全部通过（19 项；需 `-p no:anyio` 及 httpx 依赖，**且必须从 `backend/` 目录运行**——测试内 `configs/` 是相对 CWD 的路径，从仓库根运行会 11 项假失败）
- TraversableGridService DDA 射线/列拾取逻辑单元验证通过（双层楼命中正确）
- 真实环境端到端：工控机导航 + rosbridge + tStudio 已完成地图显示、多高度起终点设置、规划路径显示（用户实测）

## 9. 后续建议

已落地（2026-08-19）：

- 后端话题列表直接用 rosapi topics 响应自带的 types 数组（消除 N+1 服务调用与日志刷屏）
- 后端内容指纹去重（md5，线程池计算）：内容不变的话题（地图 2s 周期重发）跳过广播——前端不再每 2s 阻塞解析数 MB 地图，这是路径显示延迟的根因
- 新 WS 客户端重放缓存最近一帧：`app_state.last_messages`（topic → 指纹+信封文本），新连接在 welcome 后逐条重放——页面刷新/新开窗口后地图与 `/tf_static`（transient_local 只发一次）立即恢复，不依赖话题自身重发；订阅/退订/重连时清除对应条目
- `connection_status` 携带 `subscribed_topics`（ROSAdapter 订阅成功时记录；此前只有 MockAdapter 记录，rosbridge 场景前端刷新后订阅集合为空），前端 `subscribedTopicsRef` 同步恢复，保证重放数据能进 sceneData

仍待办：

- **规划器侧加 `/plan_status` 话题**（success + fail_reason + snapped 点），失败时清空旧路径/marker——前端反馈闭环的最大短板
- `/clicked_point` 类话题的 PointStampedPlugin（若用户要订阅该话题做回显，需补插件否则刷屏）

