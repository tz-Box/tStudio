import asyncio
import time
import json
import math
from typing import Dict, Any, List, Optional
from .base_adapter import BaseAdapter
import roslibpy

class ROSAdapter(BaseAdapter):
    """ROS 数据适配器 - 通过 rosbridge 连接到 ROS1/ROS2 系统
        https://github.com/RobotWebTools/rosbridge_suite"""
    
    def __init__(self):
        super().__init__()
        self.ros = None
        self.listeners = {}
        self._main_loop = None
        self.service_clients = {}
        
        # 默认启用批处理，30Hz频率
        self.enable_message_batching(30)
    
    @classmethod
    def get_config_schema(cls) -> Dict[str, Any]:
        return {
            "fields": [
                {
                    "name": "host",
                    "type": "text",
                    "label": "ROS Bridge 主机地址",
                    "default": "localhost",
                    "required": True,
                    "placeholder": "例如: localhost 或 192.168.1.100"
                },
                {
                    "name": "port",
                    "type": "number",
                    "label": "ROS Bridge 端口（默认 9090，ROS1/ROS2）",
                    "default": 9090,
                    "required": True,
                    "min": 1,
                    "max": 65535
                }
            ]
        }
    
    @classmethod
    def get_display_name(cls) -> str:
        return "ROS Bridge"
    
    async def connect(self, config: Dict[str, Any]) -> bool:
        try:
            # 保存主事件循环的引用
            self._main_loop = asyncio.get_event_loop()
            
            # 创建ROS连接
            host = config.get('host', 'localhost')
            port = config.get('port', 9090)
            
            self.ros = roslibpy.Ros(host=host, port=port)
            
            # 设置连接回调
            self.ros.on('connection', self._on_connection)
            self.ros.on('error', self._on_error)
            self.ros.on('close', self._on_close)
            
            # 连接到ROS Bridge
            self.ros.run()
            
            # 等待连接建立
            await asyncio.sleep(1)
            
            if self.ros.is_connected:
                self.is_connected = True
                self.config = config
                
                # 启动批处理任务
                await self._start_batch_update_task()
                
                try:
                    await self.subscribe_topic('/tf')
                except Exception as e:
                    print(f"Auto-subscribe /tf failed: {e}")
                try:
                    await self.subscribe_topic('/tf_static')
                except Exception as e:
                    print(f"Auto-subscribe /tf_static failed: {e}")

                print(f"Connected to ROS Bridge at {host}:{port}")
                return True
            else:
                print(f"Failed to connect to ROS Bridge at {host}:{port}")
                return False
                
        except Exception as e:
            print(f"ROS adapter connection error: {e}")
            return False
    
    async def disconnect(self) -> bool:
        """断开ROS连接"""
        try:
            # 取消所有订阅
            for topic_name in list(self.listeners.keys()):
                await self.unsubscribe_topic(topic_name)
            
            # 关闭ROS连接
            if self.ros and self.ros.is_connected:
                self.ros.close()
            
            # 停止批处理任务
            await self._stop_batch_update_task()
            
            self.is_connected = False
            return True
            
        except Exception as e:
            print(f"ROS adapter disconnection error: {e}")
            return False
    
    async def get_available_topics(self) -> List[Dict[str, str]]:
        """获取可用话题列表"""
        if not self.is_connected or not self.ros:
            return []
        
        try:
            # 获取话题列表
            future = asyncio.Future()
            
            def callback(topics):
                if not future.done():
                    future.set_result(topics)
            
            def error_callback(error):
                if not future.done():
                    future.set_exception(Exception(error))
            
            # 调用ROS服务获取话题列表
            topics_service = roslibpy.Service(self.ros, '/rosapi/topics', 'rosapi/Topics')
            topics_service.call(roslibpy.ServiceRequest(), callback, error_callback)

            topics_response = await asyncio.wait_for(future, timeout=5.0)

            # rosapi/Topics 响应自带 types 数组（与 topics 一一对应），直接使用；
            # 仅当类型缺失时才回退到逐话题查询（避免 N+1 服务调用的巨大延迟）
            names = topics_response.get('topics', [])
            types = topics_response.get('types', [])
            result = []
            fallback = []
            for i, topic in enumerate(names):
                topic_type = types[i] if i < len(types) and types[i] else None
                if topic_type:
                    result.append({'name': topic, 'type': topic_type})
                else:
                    fallback.append(topic)

            for topic in fallback:
                try:
                    topic_type = await self._get_topic_type(topic)
                    result.append({'name': topic, 'type': topic_type or 'unknown'})
                except Exception:
                    result.append({'name': topic, 'type': 'unknown'})

            return result
            
        except Exception as e:
            print(f"Error getting available topics: {e}")
            return []
    
    async def subscribe_topic(self, topic: str, message_type: str = None) -> bool:
        """订阅话题"""
        if not self.is_connected or not self.ros:
            print(f"Cannot subscribe to {topic}: not connected")
            return False
        
        try:
            # 如果已经订阅，先取消订阅
            if topic in self.listeners:
                await self.unsubscribe_topic(topic)

            # 创建一个新的回调函数来处理消息
            def message_handler(message):
                # 使用 run_coroutine_threadsafe 将协程提交到主事件循环
                # 恢复调用 _handle_ros_message 来处理和转换消息
                self._handle_ros_message(topic, message_type, message)

            # 如果没有提供消息类型，动态获取
            if not message_type:
                try:
                    message_type = await self._get_topic_type(topic)
                    if not message_type:
                        print(f"Could not determine message type for topic {topic}")
                        return False
                except Exception as e:
                    print(f"Error getting message type for {topic}: {e}")
                    return False
            
            # 创建订阅者
            listener = roslibpy.Topic(self.ros, topic, message_type)
            self.listeners[topic] = listener

            # 订阅话题并绑定回调
            listener.subscribe(message_handler)

            # 记录订阅清单：get_connection_status 会带给前端用于刷新/重连后恢复订阅集合
            self.subscribed_topics[topic] = message_type

            print(f"Subscribed to topic: {topic} with type {message_type}")
            return True
            
        except Exception as e:
            print(f"Error subscribing to topic {topic}: {e}")
            return False
    
    async def unsubscribe_topic(self, topic: str) -> bool:
        """取消订阅话题"""
        try:
            if topic in self.listeners:
                # 取消订阅
                self.listeners[topic].unsubscribe()
                del self.listeners[topic]
                
                # 从订阅列表中移除
                if topic in self.subscribed_topics:
                    del self.subscribed_topics[topic]
                
                print(f"Unsubscribed from topic: {topic}")
                return True
            else:
                print(f"Topic {topic} was not subscribed")
                return False
                
        except Exception as e:
            print(f"Error unsubscribing from topic {topic}: {e}")
            return False

    async def call_service(self, service: str, service_type: str, args: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
        """调用 rosbridge 上的 ROS 服务（服务类型需在目标主机已生成可用）

        例如目标主机的 /get_global_route（tron1_bridge_ros2/srv/GetGlobalRoute）
        返回响应 dict；未连接/超时/服务端报错返回 None。
        """
        if not self.is_connected or not self.ros:
            print(f"Cannot call service {service}: not connected")
            return None
        try:
            future = asyncio.Future()

            def callback(response):
                if not future.done():
                    future.set_result(response)

            def error_callback(error):
                if not future.done():
                    future.set_exception(Exception(str(error)))

            ros_service = roslibpy.Service(self.ros, service, service_type)
            ros_service.call(roslibpy.ServiceRequest(args or {}), callback, error_callback)

            response = await asyncio.wait_for(future, timeout=10.0)
            return dict(response)
        except asyncio.TimeoutError:
            print(f"Service call {service} timed out")
            return None
        except Exception as e:
            print(f"Service call {service} failed: {e}")
            return None

    async def _get_topic_type(self, topic: str) -> Optional[str]:
        """获取单个话题的消息类型"""
        try:
            future = asyncio.Future()
            
            def callback(response):
                if not future.done():
                    future.set_result(response.get('type'))
            
            def error_callback(error):
                if not future.done():
                    future.set_exception(Exception(error))
            
            type_service = roslibpy.Service(self.ros, '/rosapi/topic_type', 'rosapi/TopicType')
            type_service.call(
                roslibpy.ServiceRequest({'topic': topic}), 
                callback, 
                error_callback
            )
            
            return await asyncio.wait_for(future, timeout=2.0)
        except Exception as e:
            print(f"Error getting message type for {topic}: {e}")
            raise
    
    def _handle_ros_message(self, topic: str, message_type: str, message: dict):
        """处理ROS消息（集成插件系统）"""
        try:
            converted_data = self._convert_ros_message(topic, message, message_type)
            if converted_data and self._main_loop:
                asyncio.run_coroutine_threadsafe(
                    self._buffer_message(topic, converted_data, message_type), 
                    self._main_loop
                )
                
        except Exception as e:
            print(f"Error handling ROS message from {topic}: {e}")
    
    async def _disconnect_impl(self) -> bool:
        """实现具体的断开逻辑"""
        try:
            # 取消所有订阅
            for topic_name in list(self.listeners.keys()):
                await self.unsubscribe_topic(topic_name)
            
            # 关闭ROS连接
            if self.ros and self.ros.is_connected:
                self.ros.close()
            
            self.is_connected = False
            return True
            
        except Exception as e:
            print(f"ROS adapter disconnection error: {e}")
            return False
    
    def _convert_ros_message(self, topic: str, message: dict, message_type: str) -> Optional[Dict[str, Any]]:
        """转换ROS消息为统一格式"""
        try:
            return {
                'topic': topic,
                'type': 'generic',
                'message_type': message_type,
                'data': message,
                'timestamp': time.time()
            }
        except Exception as e:
            print(f"Error converting ROS message: {e}")
            return None
    
    def _on_connection(self):
        print("ROS Bridge connected")
    
    def _on_error(self, error):
        print(f"ROS Bridge error: {error}")
    
    def _on_close(self, *args, **kwargs):
        print("ROS Bridge connection closed")
        self.is_connected = False
        try:
            # 停止批处理任务，避免悬挂定时触发
            if self._main_loop:
                asyncio.run_coroutine_threadsafe(self._stop_batch_update_task(), self._main_loop)
        except Exception as e:
            print(f"Error stopping batch task on close: {e}")

    async def publish_tool_event(self, evt_type: str, data: Dict[str, Any], params: Dict[str, Any]) -> bool:
        try:
            if not self.is_connected or not self.ros:
                return False
            topic_name = params.get('publish_topic', f"/default_{evt_type}")
            message_type = self._get_ros_message_type(evt_type)
            if not message_type:
                return False
            topic = roslibpy.Topic(self.ros, topic_name, message_type)
            if evt_type == 'nav_goal':
                goals = data.get('goals') or []
                if not goals:
                    topic.unadvertise()
                    return False
                frame_id = params.get('frame_id', 'map')
                for g in goals:
                    msg = {
                        'header': {'frame_id': frame_id},
                        'pose': {
                            'position': {'x': g.get('x', 0), 'y': g.get('y', 0), 'z': g.get('z', 0)},
                            'orientation': self._yaw_to_quaternion(g.get('yaw', 0))
                        }
                    }
                    topic.publish(roslibpy.Message(msg))
                topic.unadvertise()
                return True
            elif evt_type == 'set_start_pose':
                poses = data.get('poses') or data.get('goals') or []
                if not poses:
                    topic.unadvertise()
                    return False
                frame_id = params.get('frame_id', 'map')
                for g in poses:
                    msg = {
                        'header': {'frame_id': frame_id},
                        'pose': {
                            'pose': {
                                'position': {'x': g.get('x', 0), 'y': g.get('y', 0), 'z': g.get('z', 0)},
                                'orientation': self._yaw_to_quaternion(g.get('yaw', 0))
                            },
                            'covariance': [0.0] * 36
                        }
                    }
                    topic.publish(roslibpy.Message(msg))
                topic.unadvertise()
                return True
            elif evt_type == 'clicked_point':
                # RViz "Publish Point" 等价物：起点/终点交替逻辑由规划器侧维护
                pts = data.get('points') or ([data['point']] if data.get('point') else [])
                if not pts:
                    topic.unadvertise()
                    return False
                frame_id = params.get('frame_id', 'map')
                for pt in pts:
                    msg = {
                        'header': {'frame_id': frame_id},
                        'point': {'x': pt.get('x', 0), 'y': pt.get('y', 0), 'z': pt.get('z', 0)}
                    }
                    topic.publish(roslibpy.Message(msg))
                topic.unadvertise()
                return True
            elif evt_type == 'add_mission_point':
                points = data.get('points') or []
                frame_id = params.get('frame_id', 'map')
                poses = []
                for p in points:
                    poses.append({
                        'position': {'x': p.get('x', 0), 'y': p.get('y', 0), 'z': p.get('z', 0)},
                        'orientation': self._yaw_to_quaternion(p.get('yaw', 0))
                    })
                msg = {'header': {'frame_id': frame_id}, 'poses': poses}
                topic.publish(roslibpy.Message(msg))
                topic.unadvertise()
                return True
            else:
                payload = {'type': evt_type, 'data': data, 'params': params}
                msg = {'data': json.dumps(payload)}
                topic.publish(roslibpy.Message(msg))
                topic.unadvertise()
                return True
        except Exception as e:
            print(f"ROS adapter publish error: {e}")
            return False

    def _get_ros_message_type(self, evt_type: str) -> Optional[str]:
        if evt_type == 'nav_goal':
            return 'geometry_msgs/PoseStamped'
        if evt_type == 'set_start_pose':
            return 'geometry_msgs/PoseWithCovarianceStamped'
        if evt_type == 'clicked_point':
            return 'geometry_msgs/PointStamped'
        if evt_type == 'add_mission_point':
            return 'geometry_msgs/PoseArray'
        return 'std_msgs/String'

    def _yaw_to_quaternion(self, yaw: float) -> Dict[str, float]:
        hz = yaw or 0.0
        s = math.sin(hz / 2.0)
        c = math.cos(hz / 2.0)
        return {'x': 0.0, 'y': 0.0, 'z': s, 'w': c}
