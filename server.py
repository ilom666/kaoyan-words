#!/usr/bin/env python3
"""刷单词应用统一启动入口：python3 server.py [端口]

代码按目录分类：
  backend/db.py      路径与 SQLite 连接
  backend/auth.py    账号、会话、授权
  backend/server.py  HTTP 路由与词库接口
  frontend/          静态页面与脚本
  scripts/           启动与导出脚本
  data/              词库与本地运行库
  docs/              使用文档
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from backend.server import main

if __name__ == '__main__':
    main()
