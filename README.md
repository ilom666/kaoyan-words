# 刷单词 Web 应用

基于《考研英语你还在背单词吗？》词库的本地刷词应用。Python 标准库后端 + 原生前端，零依赖、无需构建。

## 快速开始

```bash
python3 server.py
```

浏览器打开 http://localhost:8765/login.html 。首次启动会自动从 `data/words.db` 生成 `data/app.db`；默认管理员账号与密码见 [docs/OVERVIEW.md](docs/OVERVIEW.md)。

## 功能概览

- 按 Part / Lesson 选课刷词，支持随机、编组、只刷生词
- 三段式卡片、遮罩、发音、认识 / 不认识、收藏、快捷键
- 词库管理、Excel / JSON 导入导出、统计与按键自定义
- 小游戏、AI 阅读理解（DeepSeek）

## 说明文档

- [项目概览与详细说明](docs/OVERVIEW.md)：启动、鉴权、功能、词库更新、词库来源、免责声明
- [服务器部署](docs/DEPLOY.md)
- [安卓手机使用](docs/ANDROID.md)
- [DeepSeek API 接入](docs/DEEPSEEK.md)
- [Excel 模板与导入导出](docs/EXCEL.md)
- [有道词典接入](docs/YOUDAO.md)

新增说明文档统一放在 `docs/`，README 只保留概览。

> 词库由 OCR 整理，非官方出品，仅供个人学习；如有错误请以原书及课程为准。
