---
name: gd-painter
description: Generate or edit images with the GD Painter CLI. Use when the user asks an agent to create images, edit reference images, choose a generation model, use a GD Painter prompt preset, query an image task, upscale an existing result through GD Painter, or install, set up, or update the GD Painter skill and CLI on macOS or Windows.
---

# GD Painter

使用 `gd-painter` CLI 把生图任务提交到 GD Painter。所有生成都通过用户自己的 API Key 计费和隔离。

## 开始前：确认 CLI 已安装

每次要生图前，先运行 `gd-painter --version`。

- 有版本号：继续下面的流程。
- 报 `command not found`、`不是内部或外部命令`、`未知命令`，或 `models list` 之类 skill 里写的命令不存在：CLI 没装或太旧，按“安装与更新”一节处理，完成后再回来，**不要换别的办法绕过**。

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

## 安装与更新（macOS 和 Windows）

skill 和 CLI 必须同版本，否则 skill 里写的命令 CLI 可能没有。**安装和更新用同一个脚本**，它会从 `https://github.com/aidenli/gd-painter-cli.git` 的 `main` 的同一个提交里一起处理，不需要手动克隆仓库或手动复制文件。

### 第 1 步：确认 Node 和 Git

macOS 和 Windows 都执行（Windows 用 PowerShell）：

```sh
node --version
git --version
```

- Node 要求 18 或更高。缺少或太旧时，让用户安装 LTS 版：<https://nodejs.org/>，装好后**重新打开终端**再继续。
- 缺少 Git 时：macOS 运行 `xcode-select --install`；Windows 让用户安装 <https://git-scm.com/download/win>。
- 不要代替用户安装系统软件，把需要的链接发给用户，装好后再继续。

### 第 2 步：找到并运行脚本

脚本在已安装的 skill 里：`<SKILL_DIR>/scripts/update.mjs`，`<SKILL_DIR>` 是这个 `SKILL.md` 所在目录。

**已经有 skill（更新）**：

```sh
node "<SKILL_DIR>/scripts/update.mjs"
```

**只有零散文件、还没有 skill（首次安装）**：先拿到脚本再运行。macOS：

```sh
git clone --depth 1 https://github.com/aidenli/gd-painter-cli.git "$TMPDIR/gdp-cli"
node "$TMPDIR/gdp-cli/skills/gd-painter/scripts/update.mjs" --target "<你的 agent 的 skills 目录>/gd-painter"
```

Windows PowerShell：

```powershell
git clone --depth 1 https://github.com/aidenli/gd-painter-cli.git "$env:TEMP\gdp-cli"
node "$env:TEMP\gdp-cli\skills\gd-painter\scripts\update.mjs" --target "<你的 agent 的 skills 目录>\gd-painter"
```

各 agent 的 skills 目录：Codex `~/.codex/skills`（Windows 是 `$env:USERPROFILE\.codex\skills`），通用 `~/.agents/skills`，Grok `~/.grok/skills`，Claude `~/.claude/skills`，WorkBuddy `~/.workbuddy/skills`。不确定时问用户，不要猜。

脚本会：

1. 查找已安装的 skill（上面各目录）和 CLI（npm 全局目录、`PATH`、`~/.grok/bin`）。
2. 没装 CLI 时，把 CLI 放到 `~/.gd-painter/cli`（Windows：`%USERPROFILE%\.gd-painter\cli`），再执行 `npm install -g` 注册成 `gd-painter` 命令。
3. 先更新 CLI 并真实运行一次 `models list` 自检，再更新 skill。每个目录复制后逐文件比对哈希。
4. 任一步失败都会回滚该目录并以非 0 退出码报错。成功时输出 JSON。
5. 旧版本备份在 `~/.gd-painter-backups/`，不会留在 skills 目录里。

### 第 3 步：检查结果，才能说“已安装/已更新”

必须同时满足：

1. 脚本输出里 `ok` 为 `true`，且 `updated.clis[0].models` 是正数。
2. 输出里 `warnings` 为空。不为空时（例如没找到 skill 位置），按提示补上 `--target` 再运行一次。
3. 运行 `gd-painter models list` 能列出模型。

如果输出里 `on_path` 是 `false`，说明 npm 全局目录（输出里的 `bin_dir`）不在 `PATH` 上，`gd-painter` 命令暂时找不到。这时直接用输出里 `run` 字段给出的完整命令，例如 `node "~/.gd-painter/cli/bin/gd-painter.mjs" models list`，并告诉用户把 `bin_dir` 加入 `PATH`；不要因此判定安装失败。Windows 上 `npm install -g` 失败（`linked: false`）通常是权限问题，同样用 `run` 字段的命令即可正常使用。

### 第 4 步：让新 skill 生效

提示用户新开一个对话或重新加载 skill，新的 `SKILL.md` 才会生效。API Key 不在这一步配置：下次直接生图，缺 Key 时按“首次使用”一节自动打开设置页。

### 选项与限制

- `--target "<路径>/gd-painter"` 指定 skill 位置，可重复；`--cli-target "<路径>"` 指定 CLI 位置。
- `--repo` 只用于可信镜像或测试仓库，不要指向不可信代码。
- 脚本不会读取、打印或修改 API Key 和用户配置。
