# 正则种子库（随仓库分发）

`regexlib.json` 是正则库的初始快照：327 个全局分支 + 128 个正则问题及其关键词。
内容为纯正则/业务分支数据，不含通话记录、手机号等个人信息。

加载优先级：`data/seed/regexlib.json`（本机私有，可更新） > `seed/regexlib.json`（本目录）。

- 导入数据库：`POST /api/env/seed-import`（幂等，已有数据则跳过）
- 从数据库反向固化：`POST /api/env/seed-export`（覆盖本目录文件）
