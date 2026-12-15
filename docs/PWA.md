# PWA 与离线使用说明

本项目已接入 PWA（渐进式 Web 应用）：添加到手机桌面或电脑桌面后可以像 App 一样独立窗口启动，应用壳与词库离线可用，离线修改的学习进度会在联网后自动同步。

## 一、如何安装到桌面

> **前提：必须通过 HTTPS 访问**（或浏览器信任的 `localhost`）。  
> 纯 HTTP 局域网地址（如 `http://192.168.0.102:8765`）浏览器不允许注册 Service Worker，只能使用普通快捷方式，无法离线。

推荐方式：

1. **已有宝塔/域名 HTTPS 部署**：按 [DEPLOY.md](DEPLOY.md) 用域名访问 `https://你的域名/login.html`，登录后即可安装。
2. **只在家里局域网使用**：推荐用 **Tailscale Serve** 把本机 `8765` 反向代理成 `https://机器名.tailnet.ts.net`（自动配置可信 HTTPS 证书，不暴露公网）；也可以本机 Caddy/nginx 配 HTTPS 并在手机安装信任根证书。

安装步骤：

- **Android（Chrome / Edge / 多数国产浏览器）**：打开登录并登录后，浏览器菜单「添加到主屏幕 / 安装应用」，或页面满足安装条件时浏览器会弹出安装提示。安装后会以独立窗口启动，无地址栏。
- **iOS Safari**：分享菜单 →「添加到主屏幕」，会使用 `apple-mobile-web-app-capable` 与图标以独立模式启动。
- **电脑 Chrome / Edge**：地址栏右侧安装图标，或菜单「安装应用 / 创建快捷方式」。

应用清单：`frontend/manifest.webmanifest`，图标位于 `frontend/assets/icons/`。

## 二、缓存与离线策略

| 资源 / 接口 | 策略 | 说明 |
|---|---|---|
| 应用壳（HTML / CSS / JS / 图标 / manifest） | 缓存优先 + 后台更新 | `sw.js` 预缓存；页面秒开，后台无感刷新缓存；`?v=` 查询参数会被忽略匹配 |
| `GET /api/words`（词库数据） | 缓存优先 + ETag 条件更新 | 第二次打开直接读缓存；后台带 `If-None-Match` 校验，内容未变服务端返回 `304`，不重复传 3MB 词库 |
| `GET /api/state`（学习进度等） | 页面端 localStorage 缓存 | 先用 `words.state.cache` 秒开，再后台 `revalidateState()` 校验；离线时继续可读写 |
| `POST /api/state` | 在线直传 + 离线队列 | 保存时先写入本地缓存并标记 `words.state.pending=1`；失败自动定时重试，恢复联网（`online` 事件）自动补发，成功后清除标记 |
| `/api/auth/session` | 在线校验 + 离线兜底 | 登录成功在本地记录 `words.auth.cache`；离线/服务不可达时用该标记继续打开缓存内容；退出登录会清除状态缓存、登录缓存并通知 SW 删除词库缓存 |
| 词库编辑 / 导入 / 排序 | 主动失效缓存 | 前端修改词库成功后通知 SW 删除 `/api/words` 缓存，下次加载用 `X-Words-Fresh: 1` 强制拉取并更新缓存 |
| 其他接口（有道、DeepSeek、导出、管理面板接口） | 直连不缓存 | 保持原有行为 |

状态保存位置仍是服务端 SQLite（`data/app.db`），新增的艾宾浩斯复习数据也在 `/api/state` 的 `eb` 字段中随同一套缓存/同步机制工作；浏览器本地缓存只是加速与离线暂存，联网后会写回服务器。

> 多设备同时离线修改时，重新联网以最后同步的一端的整包状态为准；本项目是个人本地应用，建议避免多端同时离线修改。

## 三、服务端接口调整

- `GET /api/words` 与 `GET /api/state` 支持 `ETag` 与 `If-None-Match`，命中时返回 `304 Not Modified`（`backend/server.py` 的 `Handler._json`）。
- 静态资源策略：HTML / JS / CSS 返回 `Cache-Control: no-store`，避免发布新版本后手机仍执行旧脚本（离线由 Service Worker 缓存保证）；其他静态资源 `no-cache`。
- `/manifest.webmanifest`、图片图标等静态文件无需登录即可读取；MIME 为 `application/manifest+json`。

## 四、调试与更新

1. 浏览器 DevTools → Application：
   - **Manifest**：检查名称、图标、`display: standalone`。
   - **Service Workers**：查看 `sw.js` 状态，勾选 Offline 可模拟断网；可在 Network 面板勾选 Offline 或直接断开网络刷新页面。
   - **Cache Storage**：应看到 `words-shell-v*` 与 `words-data-v*`；`words-data` 里应缓存了 `/api/words`。
2. 页面控制台可用：
   ```js
   await caches.keys()
   await navigator.serviceWorker.getRegistrations()
   ```
3. 更新前端代码：直接发布即可，不需要手动改文件 hash——`sw.js` 会对壳资源做后台刷新；如需立即强制刷新全部客户端缓存，把 `sw.js` 顶部 `VERSION` 递增（如 `v4` → `v5`）再部署。
4. 如果手机仍看到旧界面：确认服务已重启且通过 HTTPS 访问；在浏览器里刷新一次，仍然异常时清除该站点数据/使用无痕窗口（旧的 HTTP 强缓存需刷新一次替换）。
5. 验证 ETag 接口（需登录 Cookie）：
   ```bash
   curl -si http://127.0.0.1:8765/api/words | grep -iE 'ETag|Cache-Control'
   # 带上返回的 ETag 再请求应返回 304
   curl -si -H 'If-None-Match: "你的ETag"' http://127.0.0.1:8765/api/words | head -1
   ```
6. 离线测试建议：先在线打开一次并进入首页（让 SW 完成安装、词库进入缓存），再切离线刷新；此时应能看到首页仪表盘、缓存词库与艾宾浩斯数据，选择课程/修改进度后在联网时自动同步。

## 五、目录结构

```text
frontend/
├── index.html / login.html / admin.html
├── manifest.webmanifest
├── sw.js
├── favicon.svg
├── js/        app.js auth.js pwa.js ebbinghaus.js feed.js games.js reading.js nav-guard.js
├── css/       style.css feed.css dashboard.css
└── assets/icons/  icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png
```
