from params.category_manager import CategoryParameterManager
from core.data_source_manager import DataSourceManager
from fastapi import WebSocket
from typing import List
import json, asyncio

# WebSocket连接管理
class ConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast_text(self, message_text: str):
        # 直接发送已序列化文本（broadcast 的底层路径，供缓存重放复用，避免重复序列化）
        for connection in self.active_connections:
            try:
                await connection.send_text(message_text)
            except:
                pass

    async def broadcast(self, message: dict):
        # 序列化移到线程池：数 MB 的地图消息 json.dumps 不能阻塞事件循环；
        # 且只序列化一次，多个连接共用（原实现每个连接重复 dumps）
        await self.broadcast_text(await asyncio.to_thread(json.dumps, message))

# --- 全局单例 ---
# 这些对象将在整个应用中共享
manager = ConnectionManager()
data_source_manager = DataSourceManager()
param_manager = CategoryParameterManager()

# 话题最近一帧缓存：topic -> (内容指纹 md5, data_update 信封文本)。
# 1) 指纹用于跳过静态话题（周期重发的地图等）的重复广播；
# 2) 信封文本用于新 WebSocket 客户端连接时重放（页面刷新/新开窗口无需等话题自身重发，
#    也顺带覆盖 /tf_static 这类只发一次的 transient_local 话题）。
# 订阅/退订话题时需清除对应条目：前者确保新订阅者收到首条数据，后者避免重放带出旧帧。
last_messages = {}
