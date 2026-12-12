"""项目路径与 SQLite 连接：集中管理，避免各模块重复推导路径。"""
import os
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_DIR = os.path.join(ROOT, 'frontend')
DATA_DIR = os.path.join(ROOT, 'data')
SEED_DB = os.path.join(DATA_DIR, 'words.db')               # 仓库分发的纯净词库（仅词库）
DB_FILE = os.path.join(DATA_DIR, 'app.db')                 # 本地运行库：词库 + 进度 + 账号 + 会话
EXPORT_FILE = os.path.join(DATA_DIR, 'words.export.json')  # JSON 导出用（按需生成）


def db_conn():
    os.makedirs(DATA_DIR, exist_ok=True)
    con = sqlite3.connect(DB_FILE, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA synchronous=NORMAL')
    con.execute('PRAGMA busy_timeout=5000')
    return con
