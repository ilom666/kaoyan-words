# 服务器部署说明（宝塔面板 + 域名访问）

本文只记录**部署操作步骤**；项目结构与功能说明见 [README.md](../README.md)。

## 一、准备工作

1. 服务器安装 Python 3（宝塔「软件商店」→ Python 项目环境，或使用系统自带版本）。本项目只用标准库，无需 `pip install`；截图里的 `Python 3.11.2` 可以直接用。

2. **上传项目文件**（二选一）：

   - **宝塔文件管理器**：在本地把整个项目文件夹压缩成 `words.zip`（注意压缩的是 `words` 这层文件夹，不是里面的散文件），进入宝塔「文件」→ `/www/wwwroot` → 上传 → 右键 `words.zip` → 解压，得到 `/www/wwwroot/words`。
   - **本机终端 `scp`**（macOS / Linux）：

     ```bash
     cd "/path/to/kaoyan-words"
     zip -r words.zip words -x "words/.git/*" "words/data/app.db" "words/**/__pycache__/*"
     scp words.zip root@服务器IP:/www/wwwroot/
     ```

     上传后在宝塔文件管理器里右键解压。若想保留本地的学习进度和账号，把 `-x "words/data/app.db"` 这一项删掉；否则服务会依据 `data/words.db` 生成全新运行库。

   解压后确认 `/www/wwwroot/words/` 下能看到 `server.py`、`backend/`、`frontend/`、`data/words.db`。

3. 确认服务器安全组与宝塔防火墙放行 `80`、`443`；`8765` 只给本机反向代理使用，**不要对外开放**。

## 二、宝塔面板部署

1. 进入宝塔「网站」→「Python 项目」→「添加 Python 项目」，按截图中的字段填写：

   | 字段 | 填写内容 |
   |---|---|
   | 项目名称 | `words`（仅作为标识，可自定义） |
   | Python 环境 | `Python 3.11.2`（保持截图选择即可） |
   | 启动方式 | `命令行启动` |
   | 项目路径 | `/www/wwwroot/words`（必须选到包含 `server.py` 的那一层，不是 `/www/wwwroot`） |
   | 启动命令 | `server.py 8765` |
   | 环境变量 | 选「指定变量」，添加 `WORDS_ADMIN_PASSWORD=你的强密码`（强烈建议） |
   | 启动用户 | `www`（保持默认） |
   | 安装依赖包 | 留空（零依赖） |
   | 更多设置 | 不用改 |

   **注意**：宝塔会用所选 Python 环境执行「启动命令」，所以这里填 `server.py 8765`，不要填 `python3 server.py 8765`。只有脱离宝塔、手动在终端启动时才用完整命令 `python3 server.py 8765`；用 Supervisor 时启动命令也填完整命令，工作目录设为 `/www/wwwroot/words`。

   填好后点「确定」，在项目列表中确认状态为「运行中」。

2. 站点设置 →「域名管理」绑定你的域名；在「SSL」中申请 Let's Encrypt 证书，并开启强制 HTTPS。

3. 站点设置 →「反向代理」→「添加反向代理」：
   - 目标 URL：`http://127.0.0.1:8765`
   - 发送域名：`$host`

4. 打开反代配置文件，在 `location /` 块中补齐转发头（宝塔生成的配置可能已有部分内容，保留其余行即可）：

   ```nginx
   proxy_pass http://127.0.0.1:8765;
   proxy_set_header Host $host;
   proxy_set_header X-Real-IP $remote_addr;
   proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
   proxy_set_header X-Forwarded-Proto $scheme;
   ```

   `X-Forwarded-Proto $scheme` 不能省略：服务需要它识别 HTTPS，才会把会话 Cookie 标记为 `Secure`。如果宝塔配置不方便修改，也可在启动环境变量中设置 `WORDS_COOKIE_SECURE=1` 强制开启。

5. 浏览器访问 `https://你的域名/login.html`，用管理员 `root` 登录（默认密码 `admin123`）。注册用户后，管理员在顶栏「⚙ 管理面板」中授权，该账号才能登录。

## 三、修改管理员密码（公网部署强烈建议）

默认密码写在代码里，公网部署前务必修改。在截图的「环境变量」处选择「指定变量」并添加：

```text
WORDS_ADMIN_PASSWORD = 你的强密码
```

保存后重启项目。每次启动都会用该变量覆盖 `root` 密码；未设置时使用内置默认值。若不用宝塔面板、而是手动命令行启动，则写成：

```bash
WORDS_ADMIN_PASSWORD='你的强密码' python3 server.py 8765
```

其他可选环境变量：`WORDS_HOST`（监听地址，默认 `0.0.0.0`）、`WORDS_COOKIE_SECURE=1`（强制安全 Cookie）、`DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL`、`DEEPSEEK_API_BASE`、`DEEPSEEK_TIMEOUT`。

## 四、日常维护

- **启停**：在宝塔 Python 项目面板中重启 / 停止；命令行可直接 `python3 server.py 8765`（在 `/www/wwwroot/words` 下执行）。
- **备份**：词库、学习进度、账号与会话都在 `data/app.db`，定期备份该文件即可。该文件不会被 HTTP 服务直接暴露。
- **更新代码**：先备份 `data/app.db`，再在服务器目录执行 `git pull`，最后在宝塔面板重启 Python 项目。
- **端口排查**：若本地用 `curl http://127.0.0.1:8765/api/auth/session` 能返回 JSON，说明后端正常；问题多半在域名解析、SSL 或反代配置。
