"""新 WebSocket 客户端重放 + 内容去重的回归测试

覆盖场景：
1. 页面刷新/新开窗口后，新 WS 客户端应立即收到各话题缓存的最近一帧（重放），
   不依赖话题自身周期重发（地图类话题内容不变会被去重跳过）。
2. 内容去重：相同内容不刷新缓存、不广播；内容变化才刷新。
"""
import sys
import os
import asyncio

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from fastapi.testclient import TestClient

from main import app, on_data_received
from app_state import last_messages


def _envelope(topic, v):
    """构造与 ROSAdapter._convert_ros_message 同构的消息信封"""
    return {
        'topic': topic,
        'type': 'generic',
        'message_type': 'std_msgs/String',
        'data': {'v': v},
        'timestamp': 123.0,
    }


def test_new_ws_client_receives_replay():
    last_messages.clear()
    # 无客户端时灌入一帧（broadcast 无接收者，但缓存已建立）
    asyncio.run(on_data_received('/replay_test', _envelope('/replay_test', 1)))

    try:
        with TestClient(app) as client:
            with client.websocket_connect('/api/ws') as ws:
                assert ws.receive_json()['type'] == 'connection_status'
                assert ws.receive_json()['type'] == 'system_message'
                # 新客户端应收到缓存的最近一帧（重放）
                replayed = ws.receive_json()
                assert replayed['type'] == 'data_update'
                assert replayed['topic'] == '/replay_test'
                assert replayed['data']['data']['v'] == 1
    finally:
        last_messages.clear()


def test_dedup_skips_unchanged_content():
    last_messages.clear()
    try:
        # 连接全部断开后再验证去重逻辑（避免跨事件循环发送）
        asyncio.run(on_data_received('/dedup_test', _envelope('/dedup_test', 1)))
        text_before = last_messages['/dedup_test'][1]

        # 相同内容：跳过，缓存文本对象不变
        asyncio.run(on_data_received('/dedup_test', _envelope('/dedup_test', 1)))
        assert last_messages['/dedup_test'][1] is text_before

        # 内容变化：刷新缓存
        asyncio.run(on_data_received('/dedup_test', _envelope('/dedup_test', 2)))
        assert last_messages['/dedup_test'][1] is not text_before
    finally:
        last_messages.clear()
