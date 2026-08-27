import React, { useRef, useState, useEffect, useContext } from 'react';
import { Button, Dropdown, Menu, message } from 'antd';
import { DownOutlined, FolderOpenOutlined, EyeOutlined, EyeInvisibleOutlined, DeleteOutlined, LoadingOutlined } from '@ant-design/icons';
import { localMapService } from '../services/LocalMapService';
import { AppContext } from '../services/AppContext';

/**
 * FileMenu —— 顶部菜单栏 "File" 菜单
 *
 * Open PCD Map...：选择本地 .pcd 文件加载为独立叠加地图（不走 rosbridge，
 * 地图原点与世界原点对齐）。加载解析在 worker 线程，大文件不阻塞界面。
 */
function FileMenu() {
  const inputRef = useRef(null);
  const [snapshot, setSnapshot] = useState(() => localMapService.getSnapshot());
  const { addDebugInfo } = useContext(AppContext);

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
    </>
  );
}

export default FileMenu;
