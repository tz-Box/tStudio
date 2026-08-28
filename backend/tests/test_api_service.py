import pytest
from fastapi.testclient import TestClient

# 将 'backend' 目录添加到Python的模块搜索路径
import sys
import os

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from main import app

DISCONNECTED = {"connected": False, "adapter": None, "config": {}, "subscribed_topics": []}
CONNECTED = {"connected": True, "adapter": "rosbridge", "config": {"host": "192.168.1.100", "port": 9090}, "subscribed_topics": []}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def test_service_call_not_connected(client, monkeypatch):
    """未连接数据源 → 400"""
    from app_state import data_source_manager
    monkeypatch.setattr(data_source_manager, "get_connection_status", lambda: DISCONNECTED)
    resp = client.post("/api/service/call", json={
        "service": "/get_global_route",
        "service_type": "tron1_bridge_ros2/srv/GetGlobalRoute",
    })
    assert resp.status_code == 400
    assert "未连接" in resp.json()["detail"]


def test_service_call_bad_service_name(client, monkeypatch):
    """服务名不以 / 开头 → 400"""
    from app_state import data_source_manager
    monkeypatch.setattr(data_source_manager, "get_connection_status", lambda: CONNECTED)
    resp = client.post("/api/service/call", json={
        "service": "get_global_route",
        "service_type": "tron1_bridge_ros2/srv/GetGlobalRoute",
    })
    assert resp.status_code == 400


def test_service_call_missing_fields(client):
    """缺少必填字段 → 422"""
    resp = client.post("/api/service/call", json={"service": "/get_global_route"})
    assert resp.status_code == 422


def test_service_call_failure(client, monkeypatch):
    """适配器调用失败（超时/服务不存在）→ 502，detail 附排查提示"""
    from app_state import data_source_manager
    monkeypatch.setattr(data_source_manager, "get_connection_status", lambda: CONNECTED)
    async def _fail(service, service_type, args=None):
        return None
    monkeypatch.setattr(data_source_manager, "call_service", _fail)
    resp = client.post("/api/service/call", json={
        "service": "/get_global_route",
        "service_type": "tron1_bridge_ros2/srv/GetGlobalRoute",
    })
    assert resp.status_code == 502
    assert "服务调用失败" in resp.json()["detail"]


def test_service_call_success_passthrough(client, monkeypatch):
    """成功：服务响应原样透传到 result 字段"""
    from app_state import data_source_manager
    monkeypatch.setattr(data_source_manager, "get_connection_status", lambda: CONNECTED)

    service_response = {
        "success": True,
        "path": {
            "header": {"frame_id": "map"},
            "poses": [
                {
                    "header": {"frame_id": "map"},
                    "pose": {
                        "position": {"x": 131.65, "y": 49.76, "z": 0.25},
                        "orientation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0},
                    },
                },
                {
                    "header": {"frame_id": "map"},
                    "pose": {
                        "position": {"x": 120.3, "y": 42.1, "z": 0.25},
                        "orientation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0},
                    },
                },
            ],
        },
    }

    async def _ok(service, service_type, args=None):
        assert service == "/get_global_route"
        assert args == {}
        return service_response

    monkeypatch.setattr(data_source_manager, "call_service", _ok)
    resp = client.post("/api/service/call", json={
        "service": "/get_global_route",
        "service_type": "tron1_bridge_ros2/srv/GetGlobalRoute",
    })
    assert resp.status_code == 200
    body = resp.json()
    assert body["service"] == "/get_global_route"
    assert body["result"] == service_response
