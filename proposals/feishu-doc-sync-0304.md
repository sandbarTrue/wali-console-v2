# PEVN 飞书文档自动同步

**Date:** 2026-03-04
**Task ID:** feishu-doc-sync-0304
**Source:** 周军 03-04

## Intent

在 PEVN 流程的每个阶段，自动将产出（Proposal/Solution/TestCase/验收报告）创建为飞书文档，并把飞书链接回填到 task-queue.json，使任务详情页的"相关文档"区块全部可点击跳转。

## 问题

- PEVN 产出只存在本地 markdown 文件
- 任务详情页的 5 个飞书链接全部显示"未创建"
- 用户在手机/飞书上看不到任何产出

## 解决方案

- 用 lark_manager.js 全自动创建飞书文档
- 文档 owner 从任务下达人的 sender_id（open_id）获取
- 兜底：不传 --user，lark_manager 默认转给 USER.md 配置的用户

## Scope

- `scripts/feishu-doc-sync.sh` — 通用同步脚本
- `scripts/update-feishu-url.py` — 回填 URL 到 task-queue.json
- `scripts/coco-task-hook.sh` — 完成时自动同步验收文档
