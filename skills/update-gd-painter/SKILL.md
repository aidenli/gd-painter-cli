---
name: update-gd-painter
description: Update the installed GD Painter skill from the public GitHub repository. Use when the user asks to update or refresh the GD Painter skill, or when the skill instructions may be older than the CLI/API contract.
---

# Update GD Painter Skill

Run the bundled updater:

```sh
node "<SKILL_DIR>/scripts/update.mjs"
```

The script:

1. Searches the installed skill directories:
   - `$CODEX_HOME/skills/gd-painter`
   - `~/.codex/skills/gd-painter`
   - `~/.agents/skills/gd-painter`
2. Clones `https://github.com/aidenli/gd-painter-cli.git` at `main`.
3. Copies the latest `skills/gd-painter` over each installed copy.
4. Renames the previous copy to `gd-painter.bak-<timestamp>` before replacing it.

If the skill is installed elsewhere, pass the exact skill directory:

```sh
node "<SKILL_DIR>/scripts/update.mjs" --target "/custom/path/gd-painter"
```

Use `--repo` only for a trusted mirror or test repository; never point it at untrusted code. The updater does not read, print, or modify the API Key.

After updating, start a new chat or reload skills so the new `SKILL.md` metadata is used. If the update reports no installed target, install it first:

```sh
mkdir -p ~/.agents/skills
cp -R skills/gd-painter ~/.agents/skills/
cp -R skills/update-gd-painter ~/.agents/skills/
```
