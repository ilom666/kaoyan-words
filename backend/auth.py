"""账号、密码、会话与授权：root 为唯一内置管理员，注册账号默认待授权。

以 Mixin 方式提供 Handler 的鉴权接口；依赖宿主类实现 _json() / _body()。
"""
import datetime
import hashlib
import hmac
import os
import re
import secrets
import threading
import time

from .db import db_conn

ADMIN_USERNAME = 'root'
ADMIN_PASSWORD_DEFAULT = 'admin123'
ADMIN_PASSWORD = os.environ.get('WORDS_ADMIN_PASSWORD', ADMIN_PASSWORD_DEFAULT)
SESSION_COOKIE = 'words_session'
SESSION_TTL = 7 * 24 * 3600
USERNAME_RE = re.compile(r'^[A-Za-z0-9_.-]{3,32}$')
MAX_FAILED_LOGINS = 5
LOGIN_LOCK_SECONDS = 60
_auth_lock = threading.Lock()
_failed_logins = {}


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), 200000)
    return f'pbkdf2_sha256$200000${salt}${digest.hex()}'


def verify_password(password, stored):
    try:
        algo, rounds, salt, digest = str(stored).split('$')
        if algo != 'pbkdf2_sha256':
            return False
        actual = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), int(rounds)).hex()
        return hmac.compare_digest(actual, digest)
    except (ValueError, TypeError):
        return False


def init_auth_tables(con):
    con.execute('''CREATE TABLE IF NOT EXISTS auth_users (
        username TEXT PRIMARY KEY, password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL, last_login TEXT)''')
    con.execute('''CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, expires_at REAL NOT NULL)''')
    con.execute('CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(username)')
    now_text = datetime.datetime.now().isoformat(timespec='seconds')
    root = con.execute('SELECT username FROM auth_users WHERE username=?', (ADMIN_USERNAME,)).fetchone()
    if not root:
        con.execute('INSERT INTO auth_users(username,password_hash,role,status,created_at,last_login) VALUES(?,?,?,?,?,?)',
                    (ADMIN_USERNAME, hash_password(ADMIN_PASSWORD), 'admin', 'active', now_text, None))
    elif os.environ.get('WORDS_ADMIN_PASSWORD'):
        con.execute('UPDATE auth_users SET password_hash=? WHERE username=?', (hash_password(ADMIN_PASSWORD), ADMIN_USERNAME))
    con.execute('DELETE FROM auth_sessions WHERE expires_at < ?', (time.time(),))


def session_user(token):
    if not token:
        return None
    token_hash = hashlib.sha256(token.encode('utf-8')).hexdigest()
    with db_conn() as con:
        row = con.execute('''SELECT u.username, u.role, u.status, s.expires_at
                             FROM auth_sessions s JOIN auth_users u ON u.username=s.username
                             WHERE s.token_hash=?''', (token_hash,)).fetchone()
    if not row or row['expires_at'] < time.time() or row['status'] != 'active':
        return None
    return {'username': row['username'], 'role': row['role']}


class AuthHandlerMixin:
    """挂到 Handler 上的鉴权能力：会话读取、接口路由、权限校验。"""

    def _cookie_token(self):
        for part in (self.headers.get('Cookie') or '').split(';'):
            key, _, value = part.strip().partition('=')
            if key == SESSION_COOKIE:
                return value
        return ''

    def _cookie_header(self, token, delete=False):
        secure = (self.headers.get('X-Forwarded-Proto', '').split(',')[0].strip().lower() == 'https'
                  or os.environ.get('WORDS_COOKIE_SECURE') == '1')
        max_age = '; Max-Age=0' if delete else f'; Max-Age={SESSION_TTL}'
        flag = '; Secure' if secure else ''
        return ('Set-Cookie', f'{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax{max_age}{flag}')

    def _current_user(self):
        return session_user(self._cookie_token())

    def _redirect(self, location):
        self.send_response(302)
        self.send_header('Location', location)
        self.send_header('Content-Length', '0')
        self._no_store = True
        self.end_headers()

    def _require_user(self):
        user = self._current_user()
        if not user:
            self._json({'ok': False, 'error': '请先登录'}, 401)
            return None
        return user

    def _require_admin(self):
        user = self._require_user()
        if not user:
            return None
        if user['role'] != 'admin':
            self._json({'ok': False, 'error': '仅管理员可执行此操作'}, 403)
            return None
        return user

    def _auth_get(self, path):
        try:
            if path == '/api/auth/session':
                user = self._current_user()
                self._json({'authenticated': bool(user), 'user': user,
                            'admin': bool(user and user['role'] == 'admin')})
                return
            if path == '/api/auth/users':
                if not self._require_admin():
                    return
                with db_conn() as con:
                    rows = con.execute('''SELECT username, role, status, created_at, last_login
                                          FROM auth_users
                                          ORDER BY (role='admin') DESC, created_at, username''').fetchall()
                self._json({'ok': True, 'users': [dict(r) for r in rows]})
                return
            self._json({'ok': False, 'error': 'unknown endpoint'}, 404)
        except Exception as e:
            self._json({'ok': False, 'error': str(e)[:200]}, 500)

    def _auth_post(self, path):
        try:
            body = self._body()
            if path == '/api/auth/login':
                username = str(body.get('username') or '').strip().lower()
                password = str(body.get('password') or '')
                now = time.time()
                key = (self.client_address[0], username)
                with _auth_lock:
                    attempt = _failed_logins.get(key)
                    if attempt and attempt[1] > now:
                        self._json({'ok': False,
                                    'error': f'登录失败次数过多，请 {int(attempt[1] - now)} 秒后再试'}, 429)
                        return
                with db_conn() as con:
                    row = con.execute('SELECT * FROM auth_users WHERE username=?', (username,)).fetchone()
                if not row or not verify_password(password, row['password_hash']):
                    with _auth_lock:
                        attempt = _failed_logins.get(key, [0, 0])
                        attempt[0] += 1
                        if attempt[0] >= MAX_FAILED_LOGINS:
                            attempt = [0, now + LOGIN_LOCK_SECONDS]
                        _failed_logins[key] = attempt
                    self._json({'ok': False, 'error': '用户名或密码错误'}, 401)
                    return
                if row['status'] != 'active':
                    self._json({'ok': False, 'error': '账号尚未获得管理员授权，请联系管理员'}, 403)
                    return
                with _auth_lock:
                    _failed_logins.pop(key, None)
                token = secrets.token_urlsafe(32)
                with db_conn() as con:
                    con.execute('DELETE FROM auth_sessions WHERE expires_at < ?', (now,))
                    con.execute('INSERT INTO auth_sessions(token_hash,username,expires_at) VALUES(?,?,?)',
                                (hashlib.sha256(token.encode('utf-8')).hexdigest(), username, now + SESSION_TTL))
                    con.execute('UPDATE auth_users SET last_login=? WHERE username=?',
                                (datetime.datetime.now().isoformat(timespec='seconds'), username))
                user = {'username': username, 'role': row['role']}
                self._json({'ok': True, 'user': user, 'admin': user['role'] == 'admin'},
                           headers=[self._cookie_header(token)])
                return
            if path == '/api/auth/logout':
                token = self._cookie_token()
                if token:
                    with db_conn() as con:
                        con.execute('DELETE FROM auth_sessions WHERE token_hash=?',
                                    (hashlib.sha256(token.encode('utf-8')).hexdigest(),))
                self._json({'ok': True}, headers=[self._cookie_header('', delete=True)])
                return
            if path == '/api/auth/register':
                username = str(body.get('username') or '').strip().lower()
                password = str(body.get('password') or '')
                if not USERNAME_RE.fullmatch(username):
                    self._json({'ok': False, 'error': '用户名需 3~32 位，仅支持字母、数字、_ . -'}, 400)
                    return
                if username == ADMIN_USERNAME:
                    self._json({'ok': False, 'error': '该用户名已被保留'}, 400)
                    return
                if len(password) < 6:
                    self._json({'ok': False, 'error': '密码至少 6 位'}, 400)
                    return
                with db_conn() as con:
                    if con.execute('SELECT 1 FROM auth_users WHERE username=?', (username,)).fetchone():
                        self._json({'ok': False, 'error': '用户名已存在'}, 409)
                        return
                    con.execute('''INSERT INTO auth_users(username,password_hash,role,status,created_at,last_login)
                                   VALUES(?,?,?,?,?,?)''',
                                (username, hash_password(password), 'user', 'pending',
                                 datetime.datetime.now().isoformat(timespec='seconds'), None))
                self._json({'ok': True, 'message': '注册成功，请等待管理员授权后再登录'})
                return
            if path == '/api/auth/approve':
                if not self._require_admin():
                    return
                username = str(body.get('username') or '').strip().lower()
                if username == ADMIN_USERNAME:
                    self._json({'ok': False, 'error': '管理员账号无需授权'}, 400)
                    return
                status = 'active' if body.get('approve') else 'pending'
                with db_conn() as con:
                    if not con.execute('SELECT 1 FROM auth_users WHERE username=?', (username,)).fetchone():
                        self._json({'ok': False, 'error': '账号不存在'}, 404)
                        return
                    con.execute('UPDATE auth_users SET status=? WHERE username=?', (status, username))
                    if status != 'active':
                        con.execute('DELETE FROM auth_sessions WHERE username=?', (username,))
                self._json({'ok': True, 'status': status})
                return
            if path == '/api/auth/delete':
                if not self._require_admin():
                    return
                username = str(body.get('username') or '').strip().lower()
                if username == ADMIN_USERNAME:
                    self._json({'ok': False, 'error': '不能删除管理员账号'}, 400)
                    return
                with db_conn() as con:
                    con.execute('DELETE FROM auth_users WHERE username=?', (username,))
                    con.execute('DELETE FROM auth_sessions WHERE username=?', (username,))
                self._json({'ok': True})
                return
            if path == '/api/auth/change-password':
                user = self._current_user()
                if not user:
                    self._json({'ok': False, 'error': '请先登录'}, 401)
                    return
                old_password = str(body.get('oldPassword') or body.get('old_password') or '')
                new_password = str(body.get('newPassword') or body.get('new_password') or '')
                if not old_password:
                    self._json({'ok': False, 'error': '请输入当前密码'}, 400)
                    return
                if len(new_password) < 6:
                    self._json({'ok': False, 'error': '新密码至少 6 位'}, 400)
                    return
                if len(new_password) > 128:
                    self._json({'ok': False, 'error': '新密码过长'}, 400)
                    return
                if new_password == old_password:
                    self._json({'ok': False, 'error': '新密码不能与当前密码相同'}, 400)
                    return
                username = user['username']
                with db_conn() as con:
                    row = con.execute('SELECT password_hash FROM auth_users WHERE username=?', (username,)).fetchone()
                    if not row or not verify_password(old_password, row['password_hash']):
                        self._json({'ok': False, 'error': '当前密码不正确'}, 400)
                        return
                    con.execute('UPDATE auth_users SET password_hash=? WHERE username=?',
                                (hash_password(new_password), username))
                    # 保留当前设备登录态，其他设备上的旧会话立即失效
                    token = self._cookie_token()
                    cur_hash = hashlib.sha256(token.encode('utf-8')).hexdigest() if token else ''
                    con.execute('DELETE FROM auth_sessions WHERE username=? AND token_hash != ?',
                                (username, cur_hash))
                self._json({'ok': True, 'message': '密码修改成功'})
                return
            self._json({'ok': False, 'error': 'unknown endpoint'}, 404)
        except Exception as e:
            self._json({'ok': False, 'error': str(e)[:200]}, 500)
