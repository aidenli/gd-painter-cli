# GD Painter CLI

面向 AI agent 和命令行的 GD Painter 薄客户端：生成图片、参考图编辑、查询任务和高清放大。

## 第一次使用

1. 账号由管理员邀请创建，项目不开放注册。
2. 登录 https://gdai.site/settings 。
3. 打开「API Keys」，创建名为 `AI Agent` 的 key。
4. 复制完整的 `gdp_...`，安装 CLI 后直接运行第一次生图。

安装需要 Node 18+ 和 Git。macOS：

```sh
git clone --depth 1 https://github.com/aidenli/gd-painter-cli.git "$TMPDIR/gdp-cli"
node "$TMPDIR/gdp-cli/skills/gd-painter/scripts/update.mjs" --target ~/.agents/skills/gd-painter
gd-painter generate --prompt "产品摄影，浅灰背景，柔和棚拍光"
```

Windows PowerShell：

```powershell
git clone --depth 1 https://github.com/aidenli/gd-painter-cli.git "$env:TEMP\gdp-cli"
node "$env:TEMP\gdp-cli\skills\gd-painter\scripts\update.mjs" --target "$env:USERPROFILE\.agents\skills\gd-painter"
gd-painter generate --prompt "产品摄影，浅灰背景，柔和棚拍光"
```

这个脚本会把 CLI 装到 `~/.gd-painter/cli`（Windows 是 `%USERPROFILE%\.gd-painter\cli`）并注册 `gd-painter` 命令，同时安装 skill。如果输出里 `on_path` 是 `false`，把 `bin_dir` 加入 `PATH`，或直接使用输出里 `run` 字段的完整命令。

首次缺少 API Key 时，`generate/edit` 会自动启动只监听 `127.0.0.1` 的临时页面并尝试打开浏览器。CLI 会把地址打印成 `GD_PAINTER_SETUP_URL=http://127.0.0.1:...`；即使浏览器没有自动打开，也可以手动访问这个地址。页面固定使用 `https://gdai.site/api`，只填写 API Key；验证成功后自动保存、关闭页面，并继续执行原来的生图命令，不需要先运行 `gd-painter setup`。

也可以手动提供：

```sh
GD_PAINTER_API_KEY=gdp_xxx \
GD_PAINTER_BASE_URL=https://gdai.site/api \
gd-painter status
```

说明：npm 包尚未发布；发布后可直接使用 `npm install -g gd-painter-cli` 或 `npx gd-painter-cli`。

飞书 Work 的真实操作演示见 [从登录到第一张图](https://github.com/aidenli/gd-painter-cli/blob/main/docs/feishu-work-onboarding.md)。

配置会写入：

- macOS/Linux：`~/.config/gd-painter/config.json`
- Windows：`%APPDATA%\gd-painter\config.json`
- macOS/Linux：同目录的 `env.sh`，可 `source ~/.config/gd-painter/env.sh`
- Windows：同目录的 `env.ps1`，可在 PowerShell 中 `. "$env:APPDATA\gd-painter\env.ps1"`

两个文件权限尽量设为 `0600`。命令行只显示脱敏 key。临时页面使用一次性 token、CSP、POST 表单，不记录请求体。

如果 agent 沙箱不允许写用户目录，配置会自动回退到 `$TMPDIR/gd-painter` 或当前目录 `.gd-painter`；设置页和 `status` 会显示实际路径。

如果不想自动打开浏览器：

```sh
gd-painter setup --no-open
```

终端会打印本地设置页地址。

默认 Base URL 固定为 `https://gdai.site/api`。只有自建服务或本地开发时才用 `--base-url` 覆盖。

## 常用命令

```sh
# 文生图
gd-painter generate --prompt "产品摄影，浅灰背景，柔和棚拍光" --output result.png

# 使用系统提示词预设
gd-painter generate --preset character-sheet --prompt "换成蓝衣服" --output sheet.png

# 查看可用模型并指定模型
gd-painter models list
gd-painter generate --prompt "产品摄影" --model nano-banana-2.1-lowprice --output result.png

# 参考图编辑
gd-painter edit --image ./input.png --prompt "把背景换成浅灰色" --output edited.png

# 只提交任务，不等待
gd-painter generate --prompt "海报" --no-wait

# 查询任务
gd-painter task --project <project-id> --task <task-id>

# 高清放大
gd-painter upscale --project <project-id> --task <task-id> --index 0 --method klein --output large.png
```

成功输出为 JSON，包含 `task_id`、`project_id`、`status`、`assets` 和可选的 `output`。错误输出到 stderr，并带非 0 退出码：

- `2`：缺少/无效配置
- `3`：任务失败
- `4`：任务超时或不存在

## Agent Skill

安装和更新是同一个脚本，skill 和 CLI 一起处理，macOS 与 Windows 通用。首次安装见上面的“第一次使用”；以后更新：

```sh
node ~/.agents/skills/gd-painter/scripts/update.mjs
```

Windows PowerShell 把路径换成 `$env:USERPROFILE\.agents\skills\gd-painter\scripts\update.mjs`。

更新器会自动查找各 agent 的 skill 目录（`$CODEX_HOME`、`~/.codex`、`~/.agents`、`~/.grok`、`~/.claude`、`~/.workbuddy`、magpie）和 CLI（npm 全局目录、`PATH`、`~/.grok/bin`），从 `main` 的同一个提交一起处理。先更新 CLI 并运行 `models list` 自检，再更新 skill，复制后逐文件校验哈希；任一步失败自动回滚并以非 0 退出。旧版本备份在 `~/.gd-painter-backups/`。完整的 Agent 引导步骤在 `skills/gd-painter/SKILL.md` 的“安装与更新”一节。

Skill 会要求 agent：

- 不在聊天里索要或复述 API Key；
- 首次使用时引导用户打开 `https://gdai.site/settings` 获取 key，并运行本地 `gd-painter setup`；
- 用 `--output` 保存结果、用 JSON 字段读取任务结果；
- 任务失败或超时后先查询 `task get`，不要盲目重复付费提交。

## 配置优先级

```text
--api-key / --base-url
  > GD_PAINTER_API_KEY / GD_PAINTER_BASE_URL
  > 用户配置文件
  > 默认 https://gdai.site/api
```

## 开发

```sh
npm test
npm run pack:check
node bin/gd-painter.mjs --help
```

本项目只包含 CLI 和 Agent Skill，不复制服务端生图、任务队列或存储逻辑。
