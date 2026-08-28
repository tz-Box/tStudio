from fastapi import APIRouter, HTTPException, Query, Response
from typing import Optional
from urllib.parse import quote
import asyncio
import os
import time
import urllib.error
import urllib.request

# 导入共享对象
from app_state import data_source_manager

router = APIRouter()

# 目标主机上文件服务的默认端口（python3 -m http.server 8080 --directory <地图目录>）
DEFAULT_FILE_SERVER_PORT = 8080
FETCH_TIMEOUT_SECONDS = 60

# 下载限速：HTTP 拉地图与 rosbridge 走同一条链路（尤其 WiFi），
# 不限速会把带宽挤干导致 /tf 等话题断流。默认 8MB/s 留出余量，rate_mbps=0 关闭限速。
DEFAULT_DOWNLOAD_RATE_MBPS = 8.0
DOWNLOAD_CHUNK_BYTES = 256 * 1024


def _resolve_host(host: Optional[str]) -> str:
    """host 未显式指定时，取当前 rosbridge 连接的主机地址（即目标主机 IP）"""
    if not host:
        status = data_source_manager.get_connection_status()
        host = (status.get('config') or {}).get('host')
        if not host:
            raise HTTPException(
                status_code=400,
                detail="未指定 host，且当前没有 rosbridge 连接可推断目标主机地址。"
                       "请先连接目标主机，或在请求中显式指定 host。"
            )
    # 仅允许 hostname/IP，防止拼出带 scheme 或路径的异常 URL
    if '://' in host or '/' in host or ' ' in host:
        raise HTTPException(status_code=400, detail=f"非法的 host 参数: {host}")
    return host


def _fetch_url(url: str, rate_mbps: float = 0.0) -> bytes:
    """在线程池中分块读取（PCD 需要完整 buffer，前端解析器也要求整块数据）。

    rate_mbps > 0 时按累计接收量限速：与 rosbridge 共享链路（WiFi）时
    留出带宽，避免大地图下载期间 /tf 等实时话题断流。time.sleep 在
    to_thread 工作线程里执行，不阻塞事件循环。
    """
    chunks = []
    received = 0
    start = time.monotonic()
    with urllib.request.urlopen(url, timeout=FETCH_TIMEOUT_SECONDS) as resp:
        while True:
            chunk = resp.read(DOWNLOAD_CHUNK_BYTES)
            if not chunk:
                break
            chunks.append(chunk)
            received += len(chunk)
            if rate_mbps > 0:
                # 已收 received 字节"应当"用掉的时间；落后于进度则补等待
                target_elapsed = received / (rate_mbps * 1024 * 1024)
                remaining = target_elapsed - (time.monotonic() - start)
                if remaining > 0:
                    time.sleep(min(remaining, 1.0))
    return b''.join(chunks)


@router.get("/map/host")
async def load_host_map(
    path: str = Query(..., description="目标主机上的文件路径（相对文件服务根目录）"),
    host: Optional[str] = Query(None, description="目标主机地址，缺省取 rosbridge 连接的主机"),
    port: int = Query(DEFAULT_FILE_SERVER_PORT, ge=1, le=65535, description="目标主机文件服务端口"),
    rate_mbps: float = Query(DEFAULT_DOWNLOAD_RATE_MBPS, ge=0, le=1000,
                             description="下载限速 MB/s（默认 8，保护同链路的 rosbridge 话题；0=不限速）"),
):
    """从目标主机上的文件服务代理拉取 .pcd 地图文件，返回原始字节。

    目标主机侧需启动: python3 -m http.server {port} --directory <地图目录>
    经后端中转可规避浏览器直连的 CORS 限制。
    """
    host = _resolve_host(host)

    # 逐段编码路径：兼容中文/空格等字符；路径以根目录为基准
    safe_path = "/".join(quote(seg) for seg in path.strip('/').split('/'))
    if not safe_path:
        raise HTTPException(status_code=400, detail="path 不能为空")
    url = f"http://{host}:{port}/{safe_path}"

    try:
        data = await asyncio.to_thread(_fetch_url, url, rate_mbps)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise HTTPException(status_code=404, detail=f"目标主机上找不到文件: {path}")
        raise HTTPException(
            status_code=502,
            detail=f"目标主机文件服务返回 HTTP {e.code}: {path}"
        )
    except urllib.error.URLError as e:
        raise HTTPException(
            status_code=502,
            detail=f"无法访问目标主机 {host}:{port}（{e.reason}）。"
                   f"请确认目标主机已启动文件服务: "
                   f"python3 -m http.server {port} --directory <地图目录>"
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"拉取目标主机文件失败: {e}")

    # 目录列表等非 PCD 响应的兜底检查：PCD 头部（ASCII）必含 VERSION 字段
    if b'VERSION' not in data[:1024]:
        raise HTTPException(
            status_code=415,
            detail=f"{path} 不是有效的 PCD 文件（缺少 VERSION 头字段）"
        )

    # 文件名统一 percent-encode，避免非 ASCII 字符破坏 HTTP 头；前端 decodeURIComponent 还原
    file_name = quote(os.path.basename(path.rstrip('/')), safe='')
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={"X-File-Name": file_name, "Content-Disposition": f"attachment; filename*=UTF-8''{file_name}"},
    )
