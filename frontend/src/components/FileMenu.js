import React, { useRef, useState, useEffect, useContext } from 'react';
import { Button, Dropdown, Menu, Modal, Input, InputNumber, message } from 'antd';
import {
  DownOutlined, FolderOpenOutlined, CloudDownloadOutlined,
  EyeOutlined, EyeInvisibleOutlined, DeleteOutlined, LoadingOutlined,
} from '@ant-design/icons';
import { localMapService } from '../services/LocalMapService';
import ApiService from '../services/ApiService';
import { AppContext } from '../services/AppContext';

const DEFAULT_HOST_FILE_PORT = 8080;
// 下载限速默认值（MB/s）：与后端 DEFAULT_DOWNLOAD_RATE_MBPS 一致，
// WiFi 下防止大地图下载挤占 rosbridge 带宽导致 /tf 断流；0=不限速
const DEFAULT_DOWNLOAD_RATE = 8;

/**
 * FileMenu —— 顶部菜单栏 "File" 菜单
 *
 * Open PCD Map...：选择本地 .pcd 文件加载为独立叠加地图（不走 rosbridge，
 * 地图原点与世界原点对齐）。加载解析在 worker 线程，大文件不阻塞界面。
 *
 * Load PCD from Host...：从目标主机（工控机）的文件服务拉取 .pcd 并以同样的
 * 叠加方式显示。目标主机侧需先启动 `python3 -m http.server <port> --directory <地图目录>`，
 * 前端经后端 /api/map/host 代理拉取（规避浏览器直连的 CORS 限制），
 * host 默认取当前 rosbridge 连接的目标主机 IP。
 */
function FileMenu() {
  const inputRef = useRef(null);
  const [snapshot, setSnapshot] = useState(() => localMapService.getSnapshot());
  const { addDebugInfo, connectionStatus } = useContext(AppContext);

  // "Load PCD from Host" 弹窗状态
  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [hostField, setHostField] = useState('');
  const [portField, setPortField] = useState(DEFAULT_HOST_FILE_PORT);
  const [pathField, setPathField] = useState('');
  const [rateField, setRateField] = useState(DEFAULT_DOWNLOAD_RATE);

  useEffect(() => localMapService.subscribe(setSnapshot), []);

  const hasMap = !!snapshot.geometryData;

  const handleOpenClick = () => {
    // 允许连续选择同一文件重新加载
    if (inputRef.current) inputRef.current.value = '';
    inputRef.current?.click();
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const hide = message.loading({ content: `正在解析 ${file.name} ...`, key: 'local-pcd', duration: 0 });
    try {
      await localMapService.loadFile(file);
      const { count } = localMapService.geometryData;
      message.success({ content: `已加载 ${file.name}（${count.toLocaleString()} 点）`, key: 'local-pcd' });
      addDebugInfo(`Local PCD map loaded: ${file.name} (${count.toLocaleString()} points)`, 'success');
    } catch (err) {
      console.error('[FileMenu] PCD 加载失败:', err);
      message.error({ content: `加载失败: ${err.message}`, key: 'local-pcd', duration: 5 });
      addDebugInfo(`Local PCD map load failed: ${err.message}`, 'error');
    } finally {
      hide();
    }
  };

  const openHostModal = () => {
    // host 预填当前 rosbridge 连接的目标主机；未连接时留空，由后端/用户补充
    setHostField(connectionStatus?.config?.host || '');
    setPortField(DEFAULT_HOST_FILE_PORT);
    setRateField(DEFAULT_DOWNLOAD_RATE);
    setHostModalOpen(true);
  };

  const handleHostMapLoad = async () => {
    const path = pathField.trim();
    if (!path) {
      message.warning('请填写目标主机上的 PCD 文件路径');
      return;
    }

    const hide = message.loading({ content: `正在从主机拉取 ${path} ...`, key: 'local-pcd', duration: 0 });
    setHostModalOpen(false);
    try {
      const { buffer, fileName } = await ApiService.fetchHostMap({
        host: hostField.trim(),
        port: portField || DEFAULT_HOST_FILE_PORT,
        path,
        rateMbps: rateField,
      });
      await localMapService.loadBuffer(buffer, fileName);
      const { count } = localMapService.geometryData;
      message.success({ content: `已加载主机地图 ${fileName}（${count.toLocaleString()} 点）`, key: 'local-pcd' });
      addDebugInfo(`Host PCD map loaded: ${fileName} (${count.toLocaleString()} points)`, 'success');
    } catch (err) {
      console.error('[FileMenu] 主机 PCD 拉取失败:', err);
      message.error({ content: `主机地图加载失败: ${err.message}`, key: 'local-pcd', duration: 8 });
      addDebugInfo(`Host PCD map load failed: ${err.message}`, 'error');
    } finally {
      hide();
    }
  };

  const menu = (
    <Menu>
      <Menu.Item
        key="open"
        icon={snapshot.loading ? <LoadingOutlined /> : <FolderOpenOutlined />}
        disabled={snapshot.loading}
        onClick={handleOpenClick}
      >
        Open PCD Map...
      </Menu.Item>
      <Menu.Item
        key="open-host"
        icon={snapshot.loading ? <LoadingOutlined /> : <CloudDownloadOutlined />}
        disabled={snapshot.loading}
        onClick={openHostModal}
      >
        Load PCD from Host...
      </Menu.Item>
      <Menu.Divider />
      <Menu.Item
        key="toggle"
        icon={snapshot.visible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
        disabled={!hasMap || snapshot.loading}
        onClick={() => localMapService.setVisible(!snapshot.visible)}
      >
        {snapshot.visible ? 'Hide Local Map' : 'Show Local Map'}
      </Menu.Item>
      <Menu.Item
        key="clear"
        icon={<DeleteOutlined />}
        disabled={!hasMap || snapshot.loading}
        onClick={() => {
          localMapService.clear();
          addDebugInfo('Local PCD map cleared', 'info');
        }}
      >
        Clear Local Map
      </Menu.Item>
    </Menu>
  );

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".pcd"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />
      <Dropdown overlay={menu} trigger={['click']}>
        <Button>
          File <DownOutlined />
        </Button>
      </Dropdown>

      <Modal
        title="Load PCD from Host"
        open={hostModalOpen}
        onOk={handleHostMapLoad}
        onCancel={() => setHostModalOpen(false)}
        okText="Load"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
          <div>
            <div style={{ marginBottom: 4 }}>Host（留空则取 rosbridge 连接的主机）</div>
            <Input
              placeholder="例如 192.168.1.100"
              value={hostField}
              onChange={(e) => setHostField(e.target.value)}
            />
          </div>
          <div>
            <div style={{ marginBottom: 4 }}>Port（主机上文件服务的端口）</div>
            <InputNumber
              min={1}
              max={65535}
              style={{ width: '100%' }}
              value={portField}
              onChange={(v) => setPortField(v || DEFAULT_HOST_FILE_PORT)}
            />
          </div>
          <div>
            <div style={{ marginBottom: 4 }}>下载限速 MB/s（0=不限速；限速可避免挤占话题带宽）</div>
            <InputNumber
              min={0}
              max={1000}
              step={2}
              style={{ width: '100%' }}
              value={rateField}
              onChange={(v) => setRateField(v === null || v === undefined ? DEFAULT_DOWNLOAD_RATE : v)}
            />
          </div>
          <div>
            <div style={{ marginBottom: 4 }}>Path（相对文件服务根目录的路径）</div>
            <Input
              placeholder="例如 global_map.pcd 或 maps/global_map.pcd"
              value={pathField}
              onChange={(e) => setPathField(e.target.value)}
              onPressEnter={handleHostMapLoad}
            />
          </div>
          <div style={{ color: '#888', fontSize: 12 }}>
            目标主机上需先启动文件服务：<code>python3 -m http.server {portField || DEFAULT_HOST_FILE_PORT} --directory &lt;地图目录&gt;</code>
          </div>
        </div>
      </Modal>
    </>
  );
}

export default FileMenu;
