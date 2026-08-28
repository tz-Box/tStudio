import React, { useState, useEffect, useRef, useContext } from 'react'; // Import useContext
import { message } from 'antd';
import ApiService from '../services/ApiService';
import './TopicPanel.css';
import { AppContext, GLOBAL_ROUTE_TOPIC } from '../services/AppContext'; // Import AppContext

// 全局路径自动刷新间隔
const ROUTE_REFRESH_INTERVAL_MS = 5000;

function TopicPanel({ connectionStatus, wsManager }) {
  const { topics, setTopics, subscribedTopics, setSubscribedTopics, topicDataCounts, sceneData, fetchGlobalRoute, clearGlobalRoute } = useContext(AppContext); // Use context
  const [loading, setLoading] = useState(false);
  const [fetchingRoute, setFetchingRoute] = useState(false);
  const [autoRefreshRoute, setAutoRefreshRoute] = useState(false);
  // 当前是否显示着全局路径（决定"清除"按钮是否可用）
  const hasGlobalRoute = !!sceneData && GLOBAL_ROUTE_TOPIC in sceneData;

  useEffect(() => {
    if (connectionStatus.connected) {
      loadTopics();
      // Subscribed topics are now managed by AppContext, no need to set them here from connectionStatus
    } else {
      setTopics([]);
      setSubscribedTopics(new Set()); // Clear topics in context on disconnect
    }
  }, [connectionStatus, setTopics, setSubscribedTopics]); // Add setTopics to dependency array

  const loadTopics = async () => {
    setLoading(true);
    try {
      const response = await ApiService.getTopics();
      setTopics(response.topics);
    } catch (error) {
      console.error('Failed to load topics:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleSubscribe = async (topic, messageType) => {
    try {
      await ApiService.subscribeTopic(topic, messageType);
      const status = await ApiService.getConnectionStatus();
      if (Array.isArray(status.subscribed_topics)) {
        setSubscribedTopics(new Set(status.subscribed_topics));
      }
      // No longer need to call setSubscribedTopics, as it's handled by the WebSocket event in AppContext
    } catch (error) {
      console.error('Failed to subscribe:', error);
      alert('订阅失败: ' + error.message);
    }
  };

  const handleUnsubscribe = async (topic) => {
    try {
      await ApiService.unsubscribeTopic(topic);
      const status = await ApiService.getConnectionStatus();
      if (Array.isArray(status.subscribed_topics)) {
        setSubscribedTopics(new Set(status.subscribed_topics));
      }
      // No longer need to call setSubscribedTopics, as it's handled by the WebSocket event in AppContext
    } catch (error) {
      console.error('Failed to unsubscribe:', error);
      alert('取消订阅失败: ' + error.message);
    }
  };

  // 调目标主机 /get_global_route 服务拉当前执行的全局路径（nav_msgs/Path，仅拓扑点）
  // silent=true 供自动刷新周期使用：成功/无路径不打扰，仅失败提示
  const handleFetchRoute = async (silent = false) => {
    setFetchingRoute(true);
    try {
      const res = await fetchGlobalRoute();
      if (!silent) {
        if (res.ok) message.success(`全局路径已加载（${res.count} 个拓扑点）`);
        else message.info('当前没有正在执行的全局路径');
      }
    } catch (error) {
      console.error('Failed to fetch global route:', error);
      if (!silent) message.error('获取全局路径失败: ' + error.message);
    } finally {
      setFetchingRoute(false);
    }
  };

  // 自动刷新：interval 里通过 ref 调最新的 handler，避免闭包过期
  const fetchRouteRef = useRef(handleFetchRoute);
  useEffect(() => { fetchRouteRef.current = handleFetchRoute; });

  useEffect(() => {
    if (!autoRefreshRoute || !connectionStatus.connected) return;
    const id = setInterval(() => fetchRouteRef.current(true), ROUTE_REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [autoRefreshRoute, connectionStatus.connected]);

  return (
    <div className="topic-panel">
      <h3>话题管理</h3>

      {connectionStatus.connected && (
        <button onClick={loadTopics} disabled={loading} className="refresh-btn">
          {loading ? '刷新中...' : '刷新话题'}
        </button>
      )}

      {connectionStatus.connected && (
        <div className="global-route-section" style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            onClick={() => handleFetchRoute(false)}
            disabled={fetchingRoute}
            className="refresh-btn"
            title="调用目标主机 /get_global_route 服务，显示当前执行的全局路径（拓扑点）"
          >
            {fetchingRoute ? '获取中...' : '获取全局路径'}
          </button>
          <button
            onClick={() => clearGlobalRoute()}
            disabled={!hasGlobalRoute}
            className="unsubscribe-btn"
            title="清除当前显示的全局路径"
          >
            清除路径
          </button>
          <label style={{ fontSize: 12, cursor: 'pointer', userSelect: 'none' }}>
            <input
              type="checkbox"
              checked={autoRefreshRoute}
              onChange={(e) => setAutoRefreshRoute(e.target.checked)}
            />
            {' '}自动刷新(5s)
          </label>
        </div>
      )}

      <div className="topics-list">
        {topics.map((topic, index) => (
          <div key={index} className="topic-item">
            <div className="topic-grid">
              <div className="topic-left">
                <div className="topic-name">{topic.name}</div>
                <div className="topic-type">{topic.type}</div>
              </div>
              <div className="topic-right">
                {subscribedTopics.has(topic.name) && (
                  <div className="topic-count-badge" title="接收数据次数">
                    {topicDataCounts.get(topic.name) || 0}
                  </div>
                )}
                <div className="topic-actions">
                  {subscribedTopics.has(topic.name) ? (
                    <button 
                      onClick={() => handleUnsubscribe(topic.name)}
                      className="unsubscribe-btn"
                    >
                      取消订阅
                    </button>
                  ) : (
                    <button 
                      onClick={() => handleSubscribe(topic.name, topic.type)}
                      className="subscribe-btn"
                    >
                      订阅
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {topics.length === 0 && connectionStatus.connected && !loading && (
        <div className="no-topics">没有可用的话题</div>
      )}
    </div>
  );
}

export default TopicPanel;
