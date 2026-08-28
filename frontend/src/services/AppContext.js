import React, { createContext, useState, useEffect, useRef, useContext, useCallback } from 'react'; // Import useContext
import WebSocketManager from './WebSocketManager';
import ApiService from './ApiService';
import { tfManager } from './TFManager';
import { traversableGrid } from './TraversableGridService';

export const AppContext = createContext();

// 后端连接时自动订阅的话题（ROSAdapter.connect 里写死），前端不展示接收日志
const AUTO_SUBSCRIBED_TOPICS = new Set(['/tf', '/tf_static']);

// 目标主机全局路径服务（tron1_bridge）：调用结果注入此伪话题走 PathPlugin 渲染
// （PathPlugin 按此话题名区分默认配色，导出保持单一来源）
export const GLOBAL_ROUTE_TOPIC = '/global_route';
const GLOBAL_ROUTE_SERVICE = '/get_global_route';
const GLOBAL_ROUTE_SERVICE_TYPE = 'tron1_bridge_ros2/srv/GetGlobalRoute';

// Export the hook for easy consumption
export const useAppContext = () => useContext(AppContext);

export const AppProvider = ({ children }) => {
  const [connectionStatus, setConnectionStatus] = useState({ connected: false, adapter: null, config: {}, subscribed_topics: [] });
  const [sceneData, setSceneData] = useState({});
  const [topics, setTopics] = useState([]);
  const [subscribedTopics, setSubscribedTopics] = useState(new Set());
  const subscribedTopicsRef = useRef(subscribedTopics);
  const [wsManager] = useState(() => new WebSocketManager());
  const [wsStatus, setWsStatus] = useState('disconnected');
  const [tfFrames, setTfFrames] = useState(new Map());
  const [tfHierarchy, setTfHierarchy] = useState(new Map());
  const [debugInfo, setDebugInfo] = useState([]); // Add debug info state
  const [scenePluginTemplates, setScenePluginTemplates] = useState([]);
  const [scenePluginsInitialized, setScenePluginsInitialized] = useState(false);
  const [vizConfigs, setVizConfigs] = useState({}); // Initialize with null
  const [topicDataCounts, setTopicDataCounts] = useState(new Map());
  const [currentTool, setCurrentTool] = useState('interact');
  const [toolParams, setToolParams] = useState({
    select_area: { shape: 'rectangle', frame_id: 'map', publish_topic: '/selected_area', color: '#44aa44', step_x: 1.0, step_y: 1.0 },
    nav_goal: { frame_id: 'map', publish_topic: '/goal_pose', use_action: false },
    set_start_pose: { frame_id: 'map', publish_topic: '/initialpose' },
    clicked_point: { frame_id: 'map', publish_topic: '/clicked_point', snap_to_grid: true },
    snap: { enabled: true },
    add_mission_point: { frame_id: 'map', publish_topic: '/mission_points' },
    erase_points: { frame_id: 'map' },
    measure: { frame_id: 'map' }
  });
  const [toolPreview, setToolPreview] = useState({ type: null, data: null });
  // 体素吸附悬停预览：{x,y,z,color} | null
  const [snapPreview, setSnapPreview] = useState(null);
  const [previewPublished, setPreviewPublished] = useState(false);
  const [missionPoints, setMissionPoints] = useState([]);
  const [selectedAreas, setSelectedAreas] = useState([]);
  const [navGoals, setNavGoals] = useState([]);
  const [startPoses, setStartPoses] = useState([]);
  // clicked_point 交替状态：'start' = 下一击为起点，'goal' = 下一击为终点（与规划器侧逻辑同步）
  const [clickedPointNext, setClickedPointNext] = useState('start');
  const [clickedPoints, setClickedPoints] = useState([]);

  // Add debug info function with message aggregation
  const addDebugInfo = (message, type = 'info') => {
    const timestamp = new Date().toLocaleTimeString();
    setDebugInfo(prev => {
      if (prev.length > 0 && prev[0].message === message && prev[0].type === type) {
        const newFirst = { ...prev[0], count: prev[0].count + 1, timestamp };
        return [newFirst, ...prev.slice(1)];
      }
      return [
        { timestamp, message, type, count: 1 },
        ...prev.slice(0, 99) // Keep last 100 unique entries
      ];
    });
  };

  useEffect(() => {
    subscribedTopicsRef.current = subscribedTopics;
  }, [subscribedTopics]);

  useEffect(() => {
    const handleConnectionStatus = (data) => {
      setConnectionStatus(data);
      // Sync subscribed topics from server snapshot (covers default /tf, /tf_static)
      if (Array.isArray(data.subscribed_topics)) {
        const initialSet = new Set(data.subscribed_topics);
        // 同步更新 ref：服务端重放的各话题最近一帧紧随 connection_status 到达，
        // 不能等 useEffect 异步同步，否则重放数据会因"未订阅"被丢弃
        subscribedTopicsRef.current = initialSet;
        setSubscribedTopics(initialSet);
        setTopicDataCounts(prev => {
          const m = new Map(prev);
          data.subscribed_topics.forEach(t => { if (!m.has(t)) m.set(t, 0); });
          return m;
        });
      }
      addDebugInfo(`Connection status updated: ${data.connected ? 'Connected' : 'Disconnected'} to ${data.adapter}`, 'system');
    };
    const handleDataUpdate = (message) => {
      // ROS2 的类型是 tf2_msgs/msg/TFMessage，归一化后再比较
      const msgType = typeof message.message_type === 'string' ? message.message_type.replace('/msg/', '/') : message.message_type;
      if (message.topic === '/tf' || message.topic === '/tf_static' || msgType === 'tf2_msgs/TFMessage') {
        tfManager.updateTF(message.data);
        setTfFrames(new Map(tfManager.frames));
        setTfHierarchy(new Map(tfManager.frameHierarchy));
        // TF 实时刷新由 tfManager 驱动（Frame 的 useFrame 每帧读取最新变换 + on('update') 重建树结构），
        // sceneData 仅首次插入一次用于挂载 TFWorldView，避免高频 setSceneData 重渲染整个场景
        setSceneData(prev => ('/tf' in prev || '/tf_static' in prev) ? prev : { ...prev, [message.topic]: message });
        return; // TF 不进 debug 日志（后端自动订阅，高频）
      }
      if (['/system_log','/rosout'].includes(message.topic)) {
        addDebugInfo(message.data.message, message.data.level);
      } else if (message.topic === '/traversable_map') {
        // 可通行格网格：仅供 3D 拾取吸附，不渲染（不进 sceneData，数据量大）
        traversableGrid.updateFromMarkerArray(message.data);
      } else if (subscribedTopicsRef.current.has(message.topic)) {
        setSceneData(prev => ({ ...prev, [message.topic]: message }));
        setTopicDataCounts(prev => {
          const m = new Map(prev);
          m.set(message.topic, (m.get(message.topic) || 0) + 1);
          return m;
        });
      } else if (!AUTO_SUBSCRIBED_TOPICS.has(message.topic)) {
        addDebugInfo(`Data received on topic: ${message.topic}`, 'data');
      }
    };
    const handleTopicSubscribed = (data) => {
      setSubscribedTopics(prev => new Set([...prev, data.topic]));
      setTopicDataCounts(prev => {
        const m = new Map(prev);
        if (!m.has(data.topic)) m.set(data.topic, 0);
        return m;
      });
      addDebugInfo(`Subscribed to topic: ${data.topic}`, 'system');
    };
    const handleTopicUnsubscribed = (data) => {
      setSubscribedTopics(prev => { const newSet = new Set(prev); newSet.delete(data.topic); return newSet; });
      setSceneData(prev => { const newSceneData = { ...prev }; delete newSceneData[data.topic]; return newSceneData; });
      setTopicDataCounts(prev => {
        const m = new Map(prev);
        m.delete(data.topic);
        return m;
      });
      addDebugInfo(`Unsubscribed from topic: ${data.topic}`, 'system');
    };
    const handleWebSocketConnected = () => {
      setWsStatus('connected');
      addDebugInfo('WebSocket connected', 'success');
    };
    const handleWebSocketDisconnected = () => {
      setWsStatus('disconnected');
      addDebugInfo('WebSocket disconnected', 'warning');
      setTopicDataCounts(new Map());
    };
    const handleWebSocketError = () => {
      setWsStatus('error');
      addDebugInfo('WebSocket error', 'error');
    };

    // Add these handlers
    const handleSystemMessage = (data) => {
      addDebugInfo(data.message, data.level || 'info');
    };

    const handleHeartbeat = (data) => {
      // Optional: log heartbeat to confirm connection is alive
      // console.log('Heartbeat received:', data);
    };

    wsManager.on('connection_status', handleConnectionStatus);
    wsManager.on('data_update', handleDataUpdate);
    wsManager.on('topic_subscribed', handleTopicSubscribed);
    wsManager.on('topic_unsubscribed', handleTopicUnsubscribed);
    wsManager.on('websocket_connected', handleWebSocketConnected);
    wsManager.on('websocket_disconnected', handleWebSocketDisconnected);
    wsManager.on('websocket_error', handleWebSocketError);

    // Register new listeners
    wsManager.on('system_message', handleSystemMessage);
    wsManager.on('heartbeat', handleHeartbeat);

    wsManager.connect();

    return () => {
      wsManager.disconnect();
    };
  }, [wsManager]);

  const updateToolParams = (tool, params) => {
    setToolParams(prev => ({ ...prev, [tool]: { ...prev[tool], ...params } }));
  };

  const publishToolResult = () => {
    if (!toolPreview || !toolPreview.type) return;
    const params = toolParams[toolPreview.type] || {};
    const payload = { ...toolPreview, params };
    wsManager.send({ type: 'tool_event', data: payload });
    setPreviewPublished(true);
  };

  const clearToolPreview = () => {
    setToolPreview({ type: null, data: null });
    setPreviewPublished(false);
  };

  const addMissionPoint = (pose) => {
    setMissionPoints(prev => [...prev, pose]);
  };

  const clearMissionPoints = () => {
    setMissionPoints([]);
  };

  const publishMissionPoints = () => {
    if (!missionPoints.length) return;
    const params = toolParams['add_mission_point'] || {};
    wsManager.send({ type: 'tool_event', data: { type: 'add_mission_point', data: { points: missionPoints }, params } });
  };

  const addSelectedArea = (polygon) => {
    setSelectedAreas([{ polygon, published: false }]);
  };
  const clearSelectedAreas = () => {
    setSelectedAreas([]);
  };
  const publishSelectedAreas = () => {
    if (!selectedAreas.length) return;
    const params = toolParams['select_area'] || {};
    const payloadAreas = selectedAreas.map(a => ({ polygon: a.polygon, step_x: params.step_x, step_y: params.step_y }));
    wsManager.send({ type: 'tool_event', data: { type: 'select_area', data: { areas: payloadAreas }, params } });
    setSelectedAreas(prev => prev.map(a => ({ ...a, published: true })));
  };

  const addNavGoal = (pose) => {
    setNavGoals([{ pose, published: false }]);
  };
  const clearNavGoals = () => {
    setNavGoals([]);
  };
  const publishNavGoals = () => {
    if (!navGoals.length) return;
    const params = toolParams['nav_goal'] || {};
    wsManager.send({ type: 'tool_event', data: { type: 'nav_goal', data: { goals: navGoals.map(g => g.pose) }, params } });
    setNavGoals(prev => prev.map(g => ({ ...g, published: true })));
  };
  const addStartPose = (pose) => {
    setStartPoses([{ pose, published: false }]);
  };
  const clearStartPoses = () => {
    setStartPoses([]);
  };
  const publishStartPoses = () => {
    if (!startPoses.length) return;
    const params = toolParams['set_start_pose'] || {};
    wsManager.send({ type: 'tool_event', data: { type: 'set_start_pose', data: { poses: startPoses.map(s => s.pose) }, params } });
    setStartPoses(prev => prev.map(s => ({ ...s, published: true })));
  };
  // 点击即发：每次点击立即发布 PointStamped 到 /clicked_point，并翻转下一击角色
  const publishClickedPoint = (point) => {
    const params = toolParams['clicked_point'] || {};
    const role = clickedPointNext;
    wsManager.send({ type: 'tool_event', data: { type: 'clicked_point', data: { points: [point] }, params } });
    setClickedPoints(prev => [...prev.slice(-1), { point, role }]);
    setClickedPointNext(role === 'start' ? 'goal' : 'start');
  };
  const resetClickedPointCycle = () => {
    setClickedPointNext('start');
    setClickedPoints([]);
  };

  const clearAllToolsState = () => {
    setToolPreview({ type: null, data: null });
    setPreviewPublished(false);
    setMissionPoints([]);
    setSelectedAreas([]);
    setNavGoals([]);
    setStartPoses([]);
    setClickedPointNext('start');
    setClickedPoints([]);
    setSnapPreview(null);
  };

  // 上次全局路径的点位指纹：内容未变时跳过 setSceneData，自动刷新不触发无谓重渲染
  const lastRouteFingerprintRef = useRef(null);

  // 清除显示的全局路径（伪话题移出 sceneData）；服务返回无路径时也走这里
  const clearGlobalRoute = useCallback(() => {
    lastRouteFingerprintRef.current = null;
    setSceneData(prev => {
      if (!(GLOBAL_ROUTE_TOPIC in prev)) return prev;
      const next = { ...prev };
      delete next[GLOBAL_ROUTE_TOPIC];
      return next;
    });
  }, []);

  // 调用目标主机 /get_global_route 服务，把返回的 nav_msgs/Path 注入 sceneData
  // （伪话题 /global_route，message_type 按类型分发到 PathPlugin，与订阅话题渲染路径完全一致）
  const fetchGlobalRoute = useCallback(async () => {
    const res = await ApiService.callService(GLOBAL_ROUTE_SERVICE, GLOBAL_ROUTE_SERVICE_TYPE);
    const result = res?.result;
    const poses = result?.success ? result?.path?.poses : null;

    if (Array.isArray(poses) && poses.length) {
      const fingerprint = JSON.stringify(poses.map(p => p?.pose?.position));
      if (fingerprint !== lastRouteFingerprintRef.current) {
        lastRouteFingerprintRef.current = fingerprint;
        setSceneData(prev => ({
          ...prev,
          [GLOBAL_ROUTE_TOPIC]: {
            topic: GLOBAL_ROUTE_TOPIC,
            type: 'generic',
            message_type: 'nav_msgs/msg/Path',
            data: result.path,
            timestamp: Date.now() / 1000,
          },
        }));
        addDebugInfo(`Global route loaded: ${poses.length} waypoints (via ${GLOBAL_ROUTE_SERVICE})`, 'success');
      }
      return { ok: true, count: poses.length };
    }

    // success=false：当前没有正在执行的路径，清掉旧显示
    clearGlobalRoute();
    return { ok: false };
  }, [clearGlobalRoute]);

  const value = {
    connectionStatus,
    sceneData,
    topics,
    setTopics,
    subscribedTopics,
    wsManager,
    wsStatus,
    tfFrames,
    tfHierarchy,
    setSubscribedTopics,
    debugInfo,      // Expose debug info
    addDebugInfo,   // Expose function
    scenePluginTemplates,
    setScenePluginTemplates,
    scenePluginsInitialized,
    setScenePluginsInitialized,
    vizConfigs,       // Expose viz configs
    setVizConfigs,  // Expose set function directly
    topicDataCounts,
    currentTool,
    setCurrentTool,
    toolParams,
    updateToolParams,
    toolPreview,
    setToolPreview,
    snapPreview,
    setSnapPreview,
    publishToolResult,
    previewPublished,
    clearToolPreview,
    missionPoints,
    addMissionPoint,
    clearMissionPoints,
    publishMissionPoints,
    selectedAreas,
    addSelectedArea,
    clearSelectedAreas,
    publishSelectedAreas,
    navGoals,
    addNavGoal,
    clearNavGoals,
    publishNavGoals,
    startPoses,
    addStartPose,
    clearStartPoses,
    publishStartPoses,
    clickedPointNext,
    clickedPoints,
    publishClickedPoint,
    resetClickedPointCycle,
    clearAllToolsState,
    fetchGlobalRoute, // 目标主机全局路径服务（/get_global_route）
    clearGlobalRoute, // 手动清除显示的全局路径
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};
