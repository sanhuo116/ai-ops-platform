# 技能包（随仓库分发）

新机器部署时无需手工拷贝，本目录即运行所需全部引擎。运行时优先级：

```
AIOPS_SKILLS_DIR 环境变量  >  本目录 skills/  >  ~/.codex/skills  >  ~/.agents/skills
```

解析逻辑见 `server/skillpaths.mjs`。

| 技能 | 用途 | 关键入口 |
|---|---|---|
| qushu-xunjian | 巡检取数（腾讯云 DLC 导出外呼明细） | scripts/fetch_outbound.py |
| saas-xunjian-tongyong | SaaS 通用巡检报告 DOCX | scripts/generate_report.py |
| hangzhoushebao-report | 杭州社保数据分析报告 | scripts/generate_hangzhoushebao_report.py |
| yuhangshebao-report | 余杭社保呼入巡检报告 | scripts/generate_yuhangshebao_report.py |
| chatbot-xjbg | 文本项目巡检报告 | scripts/generate_text_project_report.py |
| leitu-branch-question | 垒土分支/问题库/审核/发布 | scripts/branch.mjs、question.mjs、publish.mjs |
| zhengze-shengcheng | 三段式正则自动生成 | scripts/gen-engine.mjs |
| voiceagent-evidence-driven-optimizer | 星球会话与接口公共依赖 | scripts/planet.py |

## 本机外部依赖（不随仓库分发）

| 依赖 | 说明 | 缺失时自检显示 |
|---|---|---|
| 腾讯云 DLC 凭据 | 存于系统凭据库（macOS 钥匙串 `tencent-secret-id` / `tencent-secret-key`），不落文件 | `dlc.ok=false` |
| 百应星球登录态 | Chrome 调试端口 9222 + 已登录页签；失效时平台自动飞书通知三火 | `planet.ok=false` |
| Python 第三方包 | python-docx / openpyxl / matplotlib / pillow 等 | 脚本运行时报 ImportError |

自检接口：`GET /api/env/check`
