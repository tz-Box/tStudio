import pytest
from fastapi.testclient import TestClient
import http.server
import socket
import threading

# 将 'backend' 目录添加到Python的模块搜索路径
import sys
import os

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from main import app

# 最小合法 ASCII PCD（含 VERSION 头字段）
SAMPLE_PCD = b"""# .PCD v0.7 - Point Cloud Data file format
VERSION 0.7
FIELDS x y z
SIZE 4 4 4
TYPE F F F
COUNT 1 1 1
WIDTH 2
HEIGHT 1
VIEWPOINT 0 0 0 1 0 0 0
POINTS 2
DATA ascii
1.0 2.0 3.0
4.0 5.0 6.0
"""


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def file_server(tmp_path_factory):
    """线程内起一个 http.server 模拟目标主机上的文件服务"""
    serve_dir = tmp_path_factory.mktemp("maps")
    (serve_dir / "global_map.pcd").write_bytes(SAMPLE_PCD)
    (serve_dir / "note.txt").write_bytes(b"not a pcd")

    handler = lambda *args, **kw: http.server.SimpleHTTPRequestHandler(*args, directory=str(serve_dir), **kw)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server  # 测试用 server.server_port 访问实际端口
    server.shutdown()


def _closed_port() -> int:
    """获取一个确定没有服务监听的端口"""
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def test_load_host_map_ok(client, file_server):
    """正常拉取：字节一致 + 文件名正确"""
    resp = client.get(f"/api/map/host?host=127.0.0.1&port={file_server.server_port}&path=global_map.pcd")
    assert resp.status_code == 200
    assert resp.content == SAMPLE_PCD
    assert resp.headers["X-File-Name"] == "global_map.pcd"
    assert resp.headers["Content-Type"].startswith("application/octet-stream")


def test_load_host_map_path_with_subdir(client, file_server):
    """多级路径正确拼接（此处在服务目录下不存在 → 404 且报错含完整路径）"""
    resp = client.get(f"/api/map/host?host=127.0.0.1&port={file_server.server_port}&path=sub/dir/map.pcd")
    assert resp.status_code == 404
    assert "sub/dir/map.pcd" in resp.json()["detail"]


def test_load_host_map_not_found(client, file_server):
    """文件不存在 → 404"""
    resp = client.get(f"/api/map/host?host=127.0.0.1&port={file_server.server_port}&path=no_such.pcd")
    assert resp.status_code == 404
    assert "no_such.pcd" in resp.json()["detail"]


def test_load_host_map_not_pcd(client, file_server):
    """非 PCD 内容（如目录列表/文本文件）→ 415"""
    resp = client.get(f"/api/map/host?host=127.0.0.1&port={file_server.server_port}&path=note.txt")
    assert resp.status_code == 415


def test_load_host_map_unreachable(client):
    """目标主机文件服务未启动 → 502，错误信息附启动命令提示"""
    resp = client.get(f"/api/map/host?host=127.0.0.1&port={_closed_port()}&path=map.pcd")
    assert resp.status_code == 502
    assert "python3 -m http.server" in resp.json()["detail"]


def test_load_host_map_missing_path(client):
    """缺少必填参数 path → 422（FastAPI 校验）"""
    resp = client.get("/api/map/host?host=127.0.0.1")
    assert resp.status_code == 422


def test_load_host_map_no_host_no_connection(client, monkeypatch):
    """未指定 host 且无 rosbridge 连接可推断 → 400"""
    from app_state import data_source_manager
    monkeypatch.setattr(
        data_source_manager, "get_connection_status",
        lambda: {"connected": False, "adapter": None, "config": {}, "subscribed_topics": []},
    )
    resp = client.get("/api/map/host?path=map.pcd")
    assert resp.status_code == 400
    assert "host" in resp.json()["detail"]


def test_load_host_map_host_inferred_from_connection(client, monkeypatch, file_server):
    """未指定 host 时从 rosbridge 连接配置推断目标主机"""
    from app_state import data_source_manager
    monkeypatch.setattr(
        data_source_manager, "get_connection_status",
        lambda: {"connected": True, "adapter": "ros", "config": {"host": "127.0.0.1", "port": 9090}, "subscribed_topics": []},
    )
    resp = client.get(f"/api/map/host?port={file_server.server_port}&path=global_map.pcd")
    assert resp.status_code == 200
    assert resp.content == SAMPLE_PCD


def test_load_host_map_invalid_host(client):
    """host 带 scheme 或路径 → 400"""
    for bad in ("http://192.168.1.100", "192.168.1.100/path", "a b"):
        resp = client.get(f"/api/map/host?host={bad}&path=map.pcd")
        assert resp.status_code == 400


def test_load_host_map_rate_param(client, file_server):
    """rate_mbps 合法值透传正常、负值被 422 拒绝"""
    resp = client.get(
        f"/api/map/host?host=127.0.0.1&port={file_server.server_port}&path=global_map.pcd&rate_mbps=2"
    )
    assert resp.status_code == 200
    assert resp.content == SAMPLE_PCD

    resp = client.get(
        f"/api/map/host?host=127.0.0.1&port={file_server.server_port}&path=global_map.pcd&rate_mbps=-1"
    )
    assert resp.status_code == 422
