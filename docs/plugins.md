# Plugins

Open **Plugins** in `engineer ui`. The registry belongs to the current OS user and applies to every workspace. Engineer works with no plugin directory and no extra runtime. Commands require their own executables.

Use **Store** to browse catalog releases. Open a card to see examples, requirements and permissions. **Installed** lists all installed plugins, including disabled packages and those added with **Install from folder**. Open a plugin there to change settings, enable or disable it, or remove it.

## Where packages live

Plugin source and package tests are maintained separately from Engineer. The Store reads directories at runtime. Each package must have its own directory matching the manifest ID, for example `sql/plugin.yaml`. Git metadata stays out of the installed copy.

- Set `ENGINEER_PLUGIN_CATALOG` to a directory containing unpacked packages, or place them in `catalog/` next to the global config (normally `~/.engineer/catalog/`).
- Debug builds also look in this checkout’s ignored `plugins/` directory when neither location is configured. A clean checkout builds with an empty Store. **Install from folder** still works.
- Installation copies a package to `plugins/<id>/` next to the global config. Updating a source checkout leaves the installed copy unchanged.
- Engineer keeps [official package checksums](../crates/engineer-server/official-plugins.json) to verify release identity. Only a matching ecplane release can import legacy settings.

The following examples require the corresponding packages in the catalog.

## Start with SQL MCP

Choose **Plugins → Store → SQL MCP → Install**. The package shows **by ecplane** and an **Official** badge. A package earns that badge only when its ID and complete contents match an ecplane checksum trusted by this build. A local manifest cannot grant itself official status.

1. Installation copies the release into the ordinary plugins directory and leaves it disabled. If the global config has legacy SQL settings, the catalog installer moves the connection IDs, project restrictions, encrypted passwords and write preference into plugin settings. Existing enablement does not carry over. Review the write preference before enabling.
2. Choose **Add credential** or edit an existing connection. Leave writes off for read-only use. Use a database account with read-only permissions for independent enforcement. Select workspaces to restrict a credential. An empty selection permits all workspaces.
3. Review permissions and enable the package. **Test** runs `SELECT 1` against a saved connection. Refresh the agent tool list to see the six tools below.
4. Disable the plugin to withdraw its tools. Removal permanently deletes the installed settings and credentials. Reinstalling requires configuring them again.

The public package declares its settings in `plugin.yaml` and launches a Node.js stdio server. The registry prefixes the tool names with `sql_`.

| Tool | Purpose |
| --- | --- |
| `sql_list_databases` | List configured credential metadata |
| `sql_detect_databases` | Look for database configuration |
| `sql_get_tables` | List tables |
| `sql_get_columns` | Describe a table |
| `sql_execute_query` | Run a query |
| `sql_prompt_story` | Request SQL guidance |

For SQLite, use an absolute path for saved credentials so the Settings test and every session open the same file. For direct tool calls, pass `db_type: "sqlite"` and an existing file as `connection_string`. The plugin accepts an absolute path, a URL like `sqlite:///tmp/example.sqlite`, or a path like `database/database.sqlite` relative to the agent session directory. A missing file returns an error so a typo cannot silently create an empty database.

The list tool filters by workspace unless the caller explicitly requests all metadata. Saved connection use always checks project bindings. The package blocks mutating queries during triage and omits the upstream write flag. It runs `sql-mcp` from PATH or falls back to `npx -y @adetxt/sql-mcp@0.0.8`, which may download code. Install the executable on PATH for offline use. Both workspace and work-item sessions use the same plugin registry. There is no separate SQL settings tab or internal-mode switch.

## Carousel Agent

Choose **Plugins → Store → Carousel Agent → Install**, review the skill and choose **Enable**. This community example by `adetxt` uses the [upstream skill](https://github.com/adetxt/carousel-agent/tree/508b9f4134805e88041f7eca5db2cc9aa1054d9c/skills/carousel-agent) under its [MIT license](https://github.com/adetxt/carousel-agent/blob/508b9f4134805e88041f7eca5db2cc9aa1054d9c/LICENSE). If you installed the earlier MCP prototype, save any custom settings before removing it and installing the skill edition.

Try asking “$carousel-agent Make a seamless three-panel Instagram carousel about this project. Use a generic light kit and inspect the PNGs.”

The agent reads the installed `SKILL.md`, edits HTML and CSS under `carousels/` in the project and invokes the bundled renderer through its normal shell tools. Rendering needs Node.js 22+ and Chrome, Chromium, Edge or Brave. Video export also needs ffmpeg. The renderer accepts `CHROME_PATH` and `FFMPEG_PATH` in its environment. Render only trusted HTML. The browser executes page scripts and can load local and remote assets.

## Choosing skills in chat

Type `$` at the start of a message to see enabled plugin skills and personal and workspace skills discovered for the current runner. Type to filter, use the arrow keys to select, then press Enter or Tab to insert. Add your request after the name. Only a leading token such as `$carousel-agent` selects a skill explicitly. Use `/` for runner commands and `@` for files.

Identical copies appear once. If same-name skills have different files, choose the displayed alias, for example `$personal:story`. Disabling a plugin leaves independently installed skills available. Start a fresh chat after changing plugins to refresh the runner’s native registrations.

Open **Plugins → Installed**, select a plugin and choose **Settings** to toggle individual skills across workspaces. Expand a skill to read its description and see its command. Switching off one skill removes it from suggestions and new prompt instructions. The other skills and tools stay active. Preferences survive restarting Engineer and disabling and re-enabling the plugin.

## Skill plugins

A skill can stand alone or share a package with MCP tools, settings, hooks or a theme. A skill-only package needs no server or background process.

```yaml
id: carousel_agent
name: Carousel Agent
creator: adetxt
version: "2.0.0"
permissions: {}
contributes:
  skills:
    - path: skills/carousel-agent
```

Each path names a directory inside the package. Include `SKILL.md` and any referenced files, such as `scripts/` and `assets/`. Start the file with YAML front matter followed by instructions.

```markdown
---
name: carousel-agent
description: Create and render social carousels from HTML slides.
---

Read the brief, choose a layout and inspect each rendered slide.
```

The name must match the directory and use up to 64 lowercase letters, digits and single interior hyphens. Use a description of 1–1024 characters that tells the agent when to load the skill. Enabled skills must have unique names.

Engineer registers enabled skills for the runner process without editing global settings or project files.

- Codex uses extra skill roots, lists native skills and receives a structured skill selection.
- Claude Code loads a temporary plugin directory containing enabled skills. Engineer translates a selection to the matching Claude command when available.
- OpenCode receives skill paths through process configuration. Command Code uses `--skill`. Other ACP agents such as Antigravity can use file instructions. Engineer only translates ACP commands identified as skills.

For plugin skills without native registration, Engineer supplies names, descriptions and file paths in prompt instructions. Seeded terminal sessions also use this fallback. The agent reads the full file on demand under its normal permissions.

Disabling a plugin or changing its files stops new prompts from advertising it. Existing agent history can retain instructions already read. Start a fresh session to clear that context. Terminal sessions receive the list only at launch.

## Install a local package

1. Choose **Install from folder** and select the directory containing `plugin.yaml`. Engineer copies the files and leaves the package disabled. Keep generated files, symlinks, credentials and `config.yaml` out of the source directory.
2. Save any required settings. Review the commands, secret names and declared network destinations. Choose **Enable** only if you trust the entire package. For MCP packages, approval starts tool discovery.
3. Refresh the agent's tool list. A server named `warehouse` exporting `tables` appears as `warehouse_tables`. If the client caches its list, reconnect it.
4. Use **Disable** to withdraw skills, tools and hooks while retaining settings. **Permissions and tools → Remove plugin** deletes the installed copy and its settings. The source directory and audit history remain.

**Commands run with your OS account's privileges.** They can read files, access credentials and contact other systems. Network declarations are informational. External tools do not inherit SQL's triage restrictions. Use a dedicated OS account for stronger isolation.

## Manifest reference

An MCP contribution needs a working stdio server. This example assumes Node and a bundled `server.js`.

```yaml
id: warehouse
name: Warehouse
creator: example
version: "1.0.0"
permissions:
  exec: true
  network: [warehouse.example.org]
  secrets: [API_KEY]
contributes:
  mcp:
    command: [node, server.js]
    tools_prefix: warehouse_
  settings:
    - { key: API_KEY, label: API key, type: secret, required: true }
    - { key: region, type: choice, choices: [east, west] }
    - { key: limit, type: number }
    - { key: verbose, type: boolean }
    - { key: dataset, type: text }
```

IDs match `[a-z][a-z0-9_]*`. The optional prefix must equal the ID followed by an underscore. Core and previously approved skill and tool names cannot be claimed. Unknown contribution kinds are rejected.

Commands receive an argument vector directly, run in the installed directory and inherit PATH plus settings named `ENGINEER_PLUGIN_<UPPERCASE_KEY>`. Secret fields also need a matching entry in `permissions.secrets`. Omitted edits preserve previous values. Clear a secret explicitly to remove it. Changing package contents requires review. Write runtime data outside the package. Keep tool names stable between launches.

The host starts a fresh stdio process for each discovery or call. Hooks have a 10-second deadline. MCP requests default to 10 seconds and can set `timeout_seconds` from 1 through 120. Each listing refreshes schemas for the names approved at enablement. Re-enable to approve new tool names. Session-dependent MCP servers that require state across separate calls are unsupported.

### Records and session context

A `records` setting declares a repeating group of `fields`. Use `item_label` for its singular name. Each record has a stable ID. Settings updates merge by ID and field, and an explicit null deletes a record or clears a field. Mark nested secrets as `secret` and request them as `group.field` in `permissions.secrets`. Commands receive the records as a JSON object in the group’s environment variable. A `workspaces` field supplies an array of selected workspace IDs.

A record group can declare a `check` with an unprefixed `tool`, an ID `parameter` and fixed `arguments`. Only an enabled plugin can run a check. The host sets `ENGINEER_RECORD_CHECK=1` for these UI requests and discards the result body.

Set `permissions.context: true` to receive `ENGINEER_CWD`, `ENGINEER_WORKSPACE` when resolved and `ENGINEER_STAGE` on agent calls. An assigned session takes precedence over argument overrides.

### Notification hooks

Add a `hooks` list under `contributes`. Each matching command receives one JSON line on stdin, followed by EOF.

```yaml
hooks:
  - { event: verify_finished, command: [node, notify.js] }
```

Only commits made by the UI server emit events. Each line carries `event`, `transition_id`, `timestamp`, `workspace` and `item_id`. The four supported events are `stage_entered` (previous and new stage), `verify_finished` (run ID and passed or failed result), `ticket_done` (ticket ID and statuses) and `delivered` (successful archive move). Hook failures and timeouts never change the workflow outcome. Delivery is asynchronous, with one attempt per hook and no replay on restart.

### Themes

Add `theme: { stylesheet: theme.css }` under `contributes`. A theme-only package can use `permissions: {}`. Include both variants and use six-digit hex colors.

```css
:root { --color-text-primary: #183443; }
.dark { --color-text-primary: #effaff; }
```

See the [token allowlist](../crates/engineer-core/src/plugins/manifest.rs). The UI applies only validated token values. **Apply theme** selects one package. **Restore default**, disabling the package or invalidating it restores the default palette.

## Local files

Paths are relative to the directory containing the global config, normally `~/.engineer`.

- `plugins/<id>/plugin.yaml` and assets hold the installed package.
- `plugins/<id>/config.yaml` holds settings. Secrets use AES-256-GCM with the existing `master.key` or `ENGINEER_MASTER_KEY`. Restore the original key if decryption fails.
- `plugin-state.json` holds package digests, grants, approved skill and tool names and the selected theme.
- `plugin-audit.jsonl` records management and execution outcomes without tool arguments, setting values or process output.

V1 supports local folders and a local release catalog. Mention providers, custom panels and a hosted store remain future work.
