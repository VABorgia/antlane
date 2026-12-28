<p>
  <a href="../../README.en.md">← Back to README</a> · <a href="./features.md">Full Features</a> · <strong>CLI Guide</strong> · <a href="./security.md">Security</a> · <a href="./building.md">Architecture &amp; Build</a> · <a href="../cli.md">简体中文</a>
</p>

# CLI Runner (`antlane run`) & Windows Service Commands

Full parameter reference, usage tips, and emergency recovery instructions for `antlane.com` (`run` / `shim` / `preset` / `inbound`) and `antlane-service.exe`.

---

## 1. Transparent Per-Command Proxy (`antlane run`)

Using `antlane.com` (optionally added to the system `PATH` by the installer; `antlane.exe run` is also supported), you can launch any command and its child process tree transparently through Antlane without adding persistent App Rules:

```powershell
antlane run [ANTLANE_OPTIONS...] [--] <COMMAND> [COMMAND_ARGS...]
```

- **Argument boundary**: Only options before `<COMMAND>` (or `--`) belong to `antlane run`. Parsing stops immediately at `<COMMAND>` (or `--`), forwarding all trailing flags (including `-h`, `-p`, `-t`, `-v`) verbatim to `.exe`/`.com` targets. `.bat`/`.cmd` scripts are launched via `cmd.exe /d /v:off /s /c` with CMD-specific quoting and reject arguments containing `"`, `%`, or `CR`/`LF` (prefer `.exe` or `powershell.exe -File` when passing arbitrary untrusted strings).
- **Permissions, child processes, strict boundaries & local telemetry**: Available to both standard users and administrators; creates an ephemeral session only (no `config.json` or persistent WFP edits), and existing persistent App Rules always take precedence. Default foreground mode returns the root process exit code while keeping surviving child processes protected until the process tree exits (use `--wait-children` to block until the entire child tree finishes). With `--fail-closed` / `--strict`, Antlane independently blocks IPv6 leaks, refuses to start if shadowed by an incompatible persistent rule (such as `DIRECT`, or a persistent rule containing enabled direct-capable split lanes or direct-like failover targets), and binds a service-owned `KILL_ON_JOB_CLOSE` Job Object so the OS terminates the strict process tree if the service stops, crashes, or disables the engine (use persistent App Rules with Kill Switch for cross-reboot or offline network locks). Note that **ephemeral sessions are not incognito**: proxied traffic is still recorded in local `traffic_stats.json` (65-day retention of app name, executable path, domain stats, byte counts, connection count, and proxy; app and domain details are redacted for standard users and visible to administrators) and in-memory connection logs. When upgrading from `v0.8.0` or earlier, running the `-setup.exe` installer is recommended to install `antlane.com` and register `PATH` together; if you updated via the legacy in-app updater and `antlane.com` is missing, click **Restore CLI Launcher** in **Settings** (`antlane.exe run` also works directly in the meantime).

| `antlane run` Option | Description |
| :--- | :--- |
| `-t, --target <GROUP_OR_NODE>` | Temporarily bind to a built-in core policy group or proxy node (mutually exclusive with `-p`) |
| `-p, --proxy <NAME_OR_ID>` | Temporarily bind to a configured standalone proxy by name or UUID (mutually exclusive with `-t`) |
| `--no-children` | Proxy only the root process without inheriting to child processes |
| `-d, --detach` | Launch detached and exit `0` immediately; the service reaps the session when the process tree exits |
| `--wait-children` | Wait for the entire spawned process tree (Job Object) to exit before returning |
| `--fail-closed, --strict` | Enable session-level strict anti-leak (disables `DIRECT` fallback, blocks IPv6 independently, rejects conflicting persistent rules, and binds a service-exit `KILL_ON_JOB_CLOSE` guard) |
| `--allow-quic` | Allow QUIC (`UDP/443`) for this session |
| `--bypass-tailscale` | Bypass Tailscale CIDR ranges for direct access |
| `--bypass-lan` | Bypass Antlane's configured LAN/NAS direct allowlist |
| `-C, --cwd <DIR>` | Set the working directory for `<COMMAND>` |
| `-v, --verbose` | Print session, routing, and exit diagnostics to `stderr` |
| `-q, --quiet` | Suppress non-fatal warnings (mutually exclusive with `-v`) |
| `--dry-run` | Parse arguments, resolve `<COMMAND>`, and validate service/policy via IPC without spawning (redacts target command arguments by default) |
| `--show-args` | Used with `--dry-run` to print target command arguments in plaintext (may contain secrets/tokens) |
| `-h, --help` | Show `antlane run` help |

```powershell
# Forward -v / --proxy cleanly to curl without affecting antlane run
antlane run -t Japan curl -v --proxy http://ignored.local https://api.ip.sb

# Strict fail-closed mode waiting for the full child process tree
antlane run --fail-closed --wait-children cmd /c "git pull && npm install"

# Use `--` explicitly when the command itself starts with '-'
antlane run -p MyProxy -- -custom-tool.exe --help
```

> [!TIP]
> **Tips for CLI tools (e.g., Claude Code, Codex)**:
> - When using persistent App Rules with WFP Kill Switch, prefer **native standalone `.exe` installs**. For `LocalSystem` trust-boundary and boot-time consistency, Antlane skips sibling `.exe` scanning only for default Windows shared CLI directories (e.g., `%USERPROFILE%\.local\bin`, `.cargo\bin`, `%LOCALAPPDATA%\Volta\bin`, `scoop\shims`), administrator-configured machine `HKLM` environment paths, and recognized package-manager markers (Cargo / Scoop / Volta / Chocolatey / npm / pnpm / Go / Bun). If you place multiple unrelated CLIs in a custom folder outside those, isolate the `.exe`, disable sibling scanning, or use a strict **CLI Shim (`antlane shim add <name> --strict`)** / `antlane run --fail-closed <command>`.
> - For **npm / script-wrapped** CLIs (`.cmd` → `node.exe` → `node_modules`) or multi-hop child processes, use **transparent CLI Shims** with `--strict` enabled (`antlane shim add <name> --strict` — plain shims have strict mode **off by default**) or launch via `antlane run --fail-closed <command>`: only in strict mode does Antlane bind the service-owned kernel `KILL_ON_JOB_CLOSE` fail-closed Job Object for isolated process-tree protection without locking global `node.exe`.
> - If you need an App Rule for a specific `node.exe` / `python.exe` instance, enable **Fine-Grained Process Filtering (Cmdline / CWD)** so unrelated scripts are unaffected; filtered rules operate dynamically at runtime without installing image-level persistent WFP locks.

---

## 2. Transparent CLI Command Shims (`antlane shim`)

Using `antlane.com` (or **App Rules → CLI Shims** in the desktop UI), both standard users and administrators can create `<name>.exe` shim entrypoints managed in User `PATH`. Once User `PATH` is enabled and a new terminal is opened, run the command directly to proxy it through Antlane:

| Command | Description |
| :--- | :--- |
| `antlane shim add <name> [options]` | Create a CLI shim and generate `<name>.exe` (auto-detects target if `--command` is omitted; common flags: `-t/--target`, `-p/--proxy`, `--strict`, `--no-children`, `--allow-quic`, `--bypass-tailscale`, `--bypass-lan`, `-C/--cwd`, `--extra-arg`, `--force`) |
| `antlane shim edit <name> [options]` | Edit an existing shim (supports `--clear-route` / `--clear-cwd` / `--clear-extra-args`) |
| `antlane shim enable <name>` / `disable <name>` / `remove <name>` | Switch to Proxied mode, switch to Passthrough mode, or remove the shim and its generated binary |
| `antlane shim list [--json]` | List all configured CLI shims and their status |
| `antlane shim path [status\|enable\|disable]` | Inspect or manage the shim directory in User `PATH` (`HKCU\Environment\Path`) |
| `antlane shim sync` | Sync all shim binaries to the current Antlane CLI version |
| `antlane shim doctor [--json]` | Check User `PATH` ordering, `HKLM` system `PATH` shadowing, target resolution, and SHA-256 hash consistency |

```powershell
# Enable User PATH (takes effect in new terminals)
antlane shim path enable

# Add a strict fail-closed shim for claude bound to a group/node
antlane shim add claude --strict -t Japan

# Verify shim health, hashes, and PATH shadowing
antlane shim doctor
```

---

## 3. Quick Preset Inspection & Switching (`antlane preset`)

Using `antlane.com` (or `antlane.exe preset`), you can list and switch configuration presets from scripts or the terminal (standard users can only switch presets explicitly authorized by an administrator):

| Command | Description |
| :--- | :--- |
| `antlane preset list` | List all configuration presets and show the active preset |
| `antlane preset use <NAME_OR_ID>` | Switch the active preset by name or UUID |

---

## 4. Local Inbound Inspection (`antlane inbound`)

Using `antlane.com` (or `antlane.exe inbound`), you can inspect configured local proxy listeners, their Windows Firewall sync status, and proxy URLs:

| Command | Description |
| :--- | :--- |
| `antlane inbound list [--json]` | List the default Mixed port and all custom local inbound listeners with runtime and firewall status |
| `antlane inbound url <NAME_OR_ID>` | Print the proxy URL for a listener by name or UUID |

---

## 5. `antlane-service.exe` Service & Recovery Commands

`antlane-service.exe` provides subcommands for daemon, Windows Service, IPC, and emergency recovery (administrator privileges required for kernel/service actions):

| Command | Description |
| :--- | :--- |
| `antlane-service.exe daemon` | Run the background engine in daemon mode (default) |
| `antlane-service.exe install-service` | Register and start `AntlaneService` (`LocalSystem`, auto-start, automatic restart on failure) |
| `antlane-service.exe start-service` | Start an already-installed `AntlaneService` |
| `antlane-service.exe uninstall-service` | Stop and remove `AntlaneService` and clear persistent Antlane WFP block filters |
| `antlane-service.exe status` | Query live engine & diagnostics status over Named Pipe IPC (JSON) |
| `antlane-service.exe stop` | Gracefully stop a running daemon via IPC |
| `antlane-service.exe wfp-status` | Inspect currently active Antlane WFP kernel filters (JSON) |
| `antlane-service.exe unlock-all` | **Emergency unlock**: remove all persistent Antlane WFP block filters and persist disabling Kill Switch, enabled `Block` rules, `Block` default policies, and network automation across all presets |

> [!WARNING]
> **Emergency Unlock**: If a target app has Kill Switch armed and cannot connect while the background service is offline or stopped, restore connectivity immediately using either method:
> 1. Open **Settings** in the GUI and click **Emergency Unlock**;
> 2. Run **one** of the following in an **elevated Administrator PowerShell**, matching your installation type:
>
>    Windows Installer (default install path):
>    ```powershell
>    & "C:\Program Files\Antlane\antlane-service.exe" unlock-all
>    ```
>
>    Portable ZIP (run inside the extracted folder, e.g. `D:\Tools\Antlane\`):
>    ```powershell
>    .\antlane-service.exe unlock-all
>    ```
>
>    Build from source (run from the repository root):
>    ```powershell
>    .\target\release\antlane-service.exe unlock-all
>    ```
>
> **Scope of persisted changes & recovery**: In addition to removing all persistent WFP block filters, this command persists the following changes to disk: **disables Kill Switch in all presets, disables enabled `Block` rules, resets any `Block` default app policy to `Direct`, and disables network automation** (while keeping LAN Exposure Guard intact). After connectivity is restored, re-enable your desired Kill Switch / `Block` rules, default policy, and network automation in the GUI, or restore from a backup/snapshot.
