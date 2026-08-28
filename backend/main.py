from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from typing import Any

import sys, os, json, hashlib, asyncio, uuid
sys.path.append(".")
# 从 app_state 导入共享实例和回调所需的模块
from app_state import manager, data_source_manager, last_messages

# --- FastAPI 应用实例 ---
app = FastAPI(title="tStudio backend")

# --- 中间件 ---
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- 数据回调 ---
def _serialize_update(topic: str, data: Any):
    """在 worker 线程中执行：指纹与广播文本共用一次序列化。
    大地图消息（数 MB）原先要 dumps 两遍（指纹那遍还带 sort_keys，更慢），
    现在 payload 只 dumps 一遍，用一次性随机哨兵占位后拼回信封。
    注意：指纹基于未排序的序列化结果，rosbridge 对同构消息的键序稳定，
    连续两帧内容相同时文本亦相同，去重依然成立。"""
    payload_text = json.dumps(data.get('data'), default=str)
    fingerprint = hashlib.md5(payload_text.encode('utf-8')).hexdigest()
    sentinel = uuid.uuid4().hex  # 每次调用随机生成，不会与真实内容碰撞
    envelope = {k: v for k, v in data.items() if k != 'data'}
    envelope['data'] = sentinel
    message_text = json.dumps(
        {"type": "data_update", "topic": topic, "data": envelope}, default=str
    ).replace(f'"{sentinel}"', payload_text, 1)
    return fingerprint, message_text

async def on_data_received(topic: str, data: Any):
    """数据接收回调, 内容未变则跳过广播；有变化时缓存信封文本供新客户端重放"""
    # 大消息的序列化移到线程池，事件循环保持响应，路径等小消息不被排队阻塞
    fingerprint, message_text = await asyncio.to_thread(_serialize_update, topic, data)
    cached = last_messages.get(topic)
    if fingerprint is not None and cached is not None and cached[0] == fingerprint:
        return  # 内容与上次相同，跳过广播（静态地图周期重发）
    # 先更新缓存再广播：去重判断与新客户端重放都以最新一帧为准
    last_messages[topic] = (fingerprint, message_text)
    await manager.broadcast_text(message_text)

data_source_manager.add_data_callback(on_data_received)

# --- API路由 ---
# 导入并包含各个模块的路由
from api import api_data, api_topics, api_params, api_map, api_service

app.include_router(api_data.router, prefix="/api", tags=["Data & Connection"])
app.include_router(api_topics.router, prefix="/api", tags=["Topics & WebSocket"])
app.include_router(api_params.router, prefix="/api/params", tags=["Parameters"])
app.include_router(api_map.router, prefix="/api", tags=["Host Map"])
app.include_router(api_service.router, prefix="/api", tags=["Service Call"])

# --- 启动 ---
if __name__ == "__main__":
    import uvicorn
    # 注意这里的启动方式，对于uvicorn，它会找到app对象
    uvicorn.run("main:app", host="0.0.0.0", port=3500, reload=True)