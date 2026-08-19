from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from typing import Any

import sys, os, json, hashlib, asyncio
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
def _compute_fingerprint(data: Any):
    """在 worker 线程中计算内容指纹（数 MB 的 json.dumps 不能阻塞事件循环）"""
    try:
        # 只对实际消息内容做指纹（信封里的 timestamp 每次都变，须排除）
        return hashlib.md5(
            json.dumps(data.get('data'), sort_keys=True, default=str).encode('utf-8')
        ).hexdigest()
    except Exception:
        return None

async def on_data_received(topic: str, data: Any):
    """数据接收回调, 内容未变则跳过广播；有变化时缓存信封文本供新客户端重放"""
    # 大消息的序列化移到线程池，事件循环保持响应，路径等小消息不被排队阻塞
    fingerprint = await asyncio.to_thread(_compute_fingerprint, data)
    cached = last_messages.get(topic)
    if fingerprint is not None and cached is not None and cached[0] == fingerprint:
        return  # 内容与上次相同，跳过广播（静态地图周期重发）
    message_text = await asyncio.to_thread(
        json.dumps,
        {"type": "data_update", "topic": topic, "data": data},
    )
    # 先更新缓存再广播：去重判断与新客户端重放都以最新一帧为准
    last_messages[topic] = (fingerprint, message_text)
    await manager.broadcast_text(message_text)

data_source_manager.add_data_callback(on_data_received)

# --- API路由 ---
# 导入并包含各个模块的路由
from api import api_data, api_topics, api_params

app.include_router(api_data.router, prefix="/api", tags=["Data & Connection"])
app.include_router(api_topics.router, prefix="/api", tags=["Topics & WebSocket"])
app.include_router(api_params.router, prefix="/api/params", tags=["Parameters"])

# --- 启动 ---
if __name__ == "__main__":
    import uvicorn
    # 注意这里的启动方式，对于uvicorn，它会找到app对象
    uvicorn.run("main:app", host="0.0.0.0", port=3500, reload=True)