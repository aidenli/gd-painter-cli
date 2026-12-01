---
name: gd-painter
description: Generate or edit images with the GD Painter CLI. Use when the user asks an agent to create images, edit reference images, choose a generation model, use a GD Painter prompt preset, query an image task, upscale an existing result through GD Painter, or update this skill to the latest version.
---

# GD Painter

使用 `gd-painter` CLI 把生图任务提交到 GD Painter。所有生成都通过用户自己的 API Key 计费和隔离。

## 首次使用：直接运行命令，让 CLI 打开设置页

如果还没有 API Key，不要让用户把 Key 粘贴到聊天里，也不要让用户先执行 `gd-painter setup`。

直接运行用户本来要执行的 `gd-painter generate` 或 `gd-painter edit`。缺少 Key 时 CLI 会：

1. 自动启动只监听 `127.0.0.1` 的临时设置页，并尝试打开浏览器。
2. 页面固定使用 `https://gdai.site/api`，让用户只填写 Key。
3. 验证成功后自动保存配置、关闭页面，然后**继续执行原来的生图命令**。

如果 agent 沙箱不允许写用户目录，CLI 会自动回退到 `$TMPDIR/gd-painter` 或当前目录 `.gd-painter`，并在页面和 `status` 中显示实际配置路径。

无论浏览器是否自动打开，都必须读取 stderr 里以 `GD_PAINTER_SETUP_URL=` 开头的那一行，并把完整 URL 立即返回给用户。自动打开浏览器可能失败，不能假设用户已经看到页面。

如果 agent 的 shell 工具默认会阻塞到命令结束，就把命令放到可流式读取 stderr 的后台/PTY 会话，先读出 URL 发给用户，再继续等待同一个进程；不要新建第二个任务。

用户从哪里获取 Key：

- 账号由管理员邀请创建，项目不开放注册。
- 登录 `https://gdai.site/settings`。
- 进入「API Keys」，创建名为 `AI Agent` 的 key。
- 复制以 `gdp_` 开头的完整 Key，粘贴到本机设置页。

只有用户明确要求跳过网页时，才提示设置环境变量：

```sh
export GD_PAINTER_API_KEY=gdp_...
export GD_PAINTER_BASE_URL=https://gdai.site/api
```

不要在日志、命令回显、最终回复或生成文件里写出完整 Key。

## 生成与编辑

```sh
gd-painter generate --prompt "产品摄影，浅灰背景，柔和棚拍光" --output result.png
gd-painter edit --image ./input.png --prompt "把背景换成浅灰色" --output edited.png
```

## 选择模型

用户问“有哪些模型”或要求指定模型时，先列出当前支持的模型，再用 `--model` 传展示名：

```sh
gd-painter models list
gd-painter generate --prompt "产品摄影" --model nano-banana-2.1-lowprice --output result.png
```

- 不传 `--model` 时使用 `gpt-image-2.6-sunburst`。
- 输出里的 `references` 为 `false` 的模型不支持参考图，不要用于 `edit`。
- 用户没有指定模型时不要擅自切换；用户指定的名字不在列表里时，把列表发给用户让其选择。

系统预设可以用 `--preset character-sheet`。个人预设只有用户自己可用；知道预设 id 时也可以传给 `--preset`。

需要多张参考图时重复 `--image`，最多 9 张。

## 任务与放大

需要异步执行时加 `--no-wait`，然后查询：

```sh
gd-painter task --project <project-id> --task <task-id>
gd-painter upscale --project <project-id> --task <task-id> --index 0 --method klein
```

输出 JSON 字段：

- `ok`
- `task_id`
- `project_id`
- `status`
- `assets[]`
- `output`（使用 `--output` 时）

## 失败处理

- 退出码 `2`：缺少或无效配置。回到首次使用步骤，不要重试生图。
- 退出码 `3`：任务失败。读取 stderr JSON，必要时用 `task` 查询，不要自动重提。
- 退出码 `4`：任务超时或不存在。先查询任务，确认上游是否已执行。
- `401/403`：Key 无效或没有该操作权限，重新创建 Key。
- `429`：上游限流，等待后重试。

提交生图可能需要付费。网络错误时不要假设任务未创建；先用 `task` 查询，避免重复提交。

## 更新 Skill 和 CLI

用户要求更新 GD Painter，或出现 `未知命令`、`不支持的模型` 等 skill 说明与 CLI 行为不一致的报错时，**先更新再重试**，不要换别的办法绕过。运行本目录下的更新脚本（`<SKILL_DIR>` 是这个 `SKILL.md` 所在目录）：

```sh
node "<SKILL_DIR>/scripts/update.mjs"
```

skill 和 CLI 必须同版本，脚本会从 `https://github.com/aidenli/gd-painter-cli.git` 的 `main` 的同一个提交里一起更新：

1. 查找已安装的 skill：`$CODEX_HOME/skills`、`~/.codex/skills`、`~/.agents/skills`、`~/.grok/skills`、`~/.claude/skills`、`~/.workbuddy/skills`、`~/.config/magpie/library/skills`。
2. 查找已安装的 CLI：`PATH` 和 `~/.grok/bin` 上 `gd-painter` 指向的目录。
3. 先更新 CLI 并真实运行一次 `models list` 自检，再更新 skill。每个目录复制后逐文件比对哈希。
4. 任一步失败都会回滚该目录并以非 0 退出码报错；成功时输出 JSON，含 `commit`、各目录路径和备份位置。
5. 旧版本备份在 `~/.gd-painter-backups/`，不会留在 skills 目录里。

装在其他位置时，用 `--target "/自定义路径/gd-painter"` 指定 skill、`--cli-target "/自定义路径/gd-painter-cli"` 指定 CLI。`--repo` 只用于可信镜像或测试仓库，不要指向不可信代码。脚本不会读取、打印或修改 API Key 和用户配置。

必须检查输出里的 `ok` 为 `true`，才能说“已更新”。更新完成后，提示用户新开对话或重新加载 skill，新的 `SKILL.md` 才会生效。
