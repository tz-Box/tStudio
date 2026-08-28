from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Dict, Any

# 导入共享对象
from app_state import data_source_manager

router = APIRouter()

class ServiceCallRequest(BaseModel):
    service: str
    service_type: str
    args: Dict[str, Any] = {}

@router.post("/service/call")
async def call_ros_service(request: ServiceCallRequest):
    """调用目标主机上的 ROS 服务（经当前连接的 rosbridge），返回服务响应。

    例：{"service": "/get_global_route", "service_type": "tron1_bridge_ros2/srv/GetGlobalRoute"}
    响应：{"service": "...", "result": {服务原始响应字段}}
    """
    if not request.service.startswith('/'):
        raise HTTPException(status_code=400, detail=f"服务名需以 / 开头: {request.service}")

    status = data_source_manager.get_connection_status()
    if not status['connected']:
        raise HTTPException(status_code=400, detail="未连接数据源，无法调用服务")

    result = await data_source_manager.call_service(request.service, request.service_type, request.args)
    if result is None:
        raise HTTPException(
            status_code=502,
            detail=f"服务调用失败: {request.service}"
                   f"（检查服务类型 {request.service_type} 是否正确、目标主机上服务是否存在/在线）"
        )
    return {"service": request.service, "result": result}
