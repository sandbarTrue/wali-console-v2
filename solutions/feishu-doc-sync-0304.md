# Solution: PEVN 飞书文档自动同步

## 技术方案

用 lark_manager.js 实现全自动飞书文档同步。

### 核心脚本

`scripts/feishu-doc-sync.sh` — 通用同步脚本：
1. 读取本地 md 文件
2. 调用 lark_manager create 创建飞书文档
3. 传 --user 转移 owner 给任务下达人
4. 调用 update-feishu-url.py 回填 URL 到 task-queue.json

### Owner 逻辑
- 注册任务时存 owner_open_id = sender_id（消息来源的 open_id）
- 创建文档时传 --user $owner_open_id
- 兜底：不传 --user，lark_manager 默认转给 USER.md 配置的用户

### 改动文件
1. `scripts/feishu-doc-sync.sh` — 新建，通用同步脚本
2. `scripts/update-feishu-url.py` — 新建，回填飞书 URL
3. `scripts/coco-task-hook.sh` — 修改，完成时自动同步验收文档
