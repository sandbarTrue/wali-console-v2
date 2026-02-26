### 瓦力任务系统（wali-console）
- 项目路径: {{CONSOLE_DIR}}
- 脚本路径: {{SCRIPTS_DIR}}
- Skill: {{SKILL_DIR}}/SKILL.md（详细用法在 Skill 里）
- 添加任务: `bash {{SCRIPTS_DIR}}/auto-register-task.sh "任务名"`
- 更新状态: `bash {{SCRIPTS_DIR}}/update-task.sh <task_id> <done|failed>`
- 验收: `bash {{SCRIPTS_DIR}}/verify.sh <task_id>` → `bash {{SCRIPTS_DIR}}/final-verify.sh <task_id>`
- 守卫: `bash {{SCRIPTS_DIR}}/task-guard.sh`（heartbeat 必跑）
- **铁律**: 新任务必须 auto-register，完成前必须 verify + final-verify，守卫报问题必须修
