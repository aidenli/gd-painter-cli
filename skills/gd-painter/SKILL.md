---
name: gd-painter
description: Generate or edit images with the GD Painter CLI. Use when the user asks an agent to create images, edit reference images, use a GD Painter prompt preset, query an image task, or upscale an existing result through GD Painter.
---

# GD Painter

使用 `gd-painter` CLI 把生图任务提交到 GD Painter。所有生成都通过用户自己的 API Key 计费和隔离。

## 首次使用：先拿 Key，再本地填写

如果 `gd-painter status` 报缺少 API Key，不要让用户把 Key 粘贴到聊天里，也不要伪造 Key。

向用户说明并停下：

1. 账号由管理员邀请创建，项目不开放注册。
2. 打开 `https://gdai.site/settings` 并登录。
3. 进入「API Keys」，创建名为 `AI Agent` 的 key。
4. 复制以 `gdp_` 开头的完整 Key。
5. 在本地终端运行 `gd-painter setup`。它会打开一个 `127.0.0.1` 临时页面，页面固定使用 `https://gdai.site/api`，让用户在本地表单里只填写 Key；不要要求用户把 Key 发到聊天。

如果 CLI 没有自动打开浏览器，读取 stderr 里的 `http://127.0.0.1:.../setup/...` 地址交给用户。

如果 agent 不能运行交互终端，提示用户设置：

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
