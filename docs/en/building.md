<p>
  <a href="../../README.en.md">← Back to README</a> · <a href="./features.md">Full Features</a> · <a href="./cli.md">CLI Guide</a> · <a href="./security.md">Security</a> · <strong>Architecture &amp; Build</strong> · <a href="../building.md">简体中文</a>
</p>

# Architecture & Build from Source

This document describes Antlane's internal architecture, workspace layout, and step-by-step instructions to build and package from source.

---

## 1. Architecture Diagram

```mermaid
flowchart LR
    GUI["Antlane GUI (Tauri v2 + React 19)"] <-->|"AntlaneControl / AntlaneUser IPC"| SVC["antlane-service (LocalSystem / Admin)"]
    subgraph CORE["antlane-core Engine"]
        WD["WinDivert 2.2 (TCP/UDP + Transparent DNS 53)"] --> PT["ProcessTree + Nested Job Objects"]
        PT --> SNF["Zero-MITM Sniffer (TLS SNI / HTTP Host)"]
        SNF --> RELAY["TCP / UDP Relay, Direct Bypass & Transparent DNS"]
        WSL["WSL 2 Mixed Proxy Channel"] --> KERNEL
        WFP["WFP 6-Level Kernel Kill Switch (Persistent BLOCK / Dynamic PERMIT)"]
    end
    SVC --- CORE
    RELAY -->|"SOCKS5 (ATYP=0x03) / Built-in DNS"| KERNEL["Built-in Core (Profiles / Templates / Groups / Custom Proxies)"]
    KERNEL --> REMOTE["Remote Proxy Nodes / Exit Probes / Direct Egress"]
```

---

## 2. Workspace Layout

| Path | Description |
| :--- | :--- |
| [`crates/antlane-common`](../../crates/antlane-common) | Shared config schema (default app policy, app rules, fine-grained process filters, split-lane exceptions, per-rule Exit Guard, desktop notification preferences, LAN allowlist, custom local inbound listeners, WSL proxy, presets, automation, subscriptions, routing, DNS, backup v3), CLI shim manifest (`shim.rs`), IPC protocol, process lineage, and connection diagnostic models |
| [`crates/antlane-core`](../../crates/antlane-core) | Core engine: WinDivert FFI & batched interceptor (with split-lane routing, fine-grained cmdline/CWD matching, and direct flow caching), NAT table, ProcessTree / Job Object lineage & snapshots, Zero-MITM SNI/Host sniffer, transparent DNS proxy, custom local inbound listeners & WSL 2 mixed proxy channel, Windows Firewall COM rule sync, proxied traffic (with domain attribution), connection diagnostics & live connection stats collector, Exit IP purity & AI service probes, per-rule AI Exit Guard (`exit_guard`), preset registry & switch journal, multi-condition network watcher & LAN Exposure Guard, built-in core supervision/updater & template parser, 6-level WFP Kill Switch manager, DPAPI persistence & 3-stage backup recovery |
| [`crates/antlane-service`](../../crates/antlane-service) | Elevated daemon & Windows Service (`AntlaneService`), 3-tier Named Pipe IPC server, automation coordinator, persistent system log store, safe self-update swap & service migration / Uninstall registry sync, and CLI subcommands |
| [`crates/antlane-cli`](../../crates/antlane-cli) | Lightweight console launcher (`antlane.com`: `antlane run` transparent proxy with strict process-tree anti-leak tracking, `antlane shim` transparent CLI command shim management, `antlane preset list/use` quick preset switching, and `antlane inbound list/url` local inbound inspection) |
| [`src-tauri`](../../src-tauri) | Tauri v2 desktop shell (`antlane.exe`): Windows 11 Mica backdrop, Lightweight Mode (close-to-unload WebView2 & persisted UI preferences), Windows native Toast alert notifications (`notifications.rs`), CLI shim management (`shims.rs`), running process & instance inspection (`process_picker.rs`), two-tier privilege switching & UAC service bootstrap, Windows startup registration, expanded system tray (Presets & Local Inbounds submenus, multi-line tooltip) lifecycle, single-instance guard, native `.exe` & MSIX icon extractor, and GitHub Releases auto-updater |
| [`ui`](../../ui) | React 19 + TypeScript + Vite frontend (Dashboard, App Rules [with CLI Shims & Local Inbounds], Routing Rules, Proxies, Subscriptions, Presets, Automation, Connection Logs [with Live Connections & Process Lineage], Traffic Stats, System Logs, Settings) |
| [`installer`](../../installer) | NSIS 3 x64 multilingual installer & safe uninstaller (`antlane.nsi`: architecture & WebView2 checks, `AntlaneService` setup/migration, safe WFP, driver & custom inbound firewall cleanup) |
| [`scripts`](../../scripts) | Helper scripts: `fetch-windivert.ps1` (downloads & SHA-256 verifies WinDivert 2.2.2), `fetch-mihomo.ps1` (downloads & SHA-256 verifies the built-in core & `geoip.metadb` / `geoip.dat` / `geosite.dat`), `run-dev-elevated.ps1` (elevated dev launcher), and `package-release.ps1` (PE DLL import check, Portable ZIP, NSIS installer, and `SHA256SUMS.txt`) |

---

## 3. Prerequisites

- **OS**: Windows 10 / 11 (x64)
- **Privileges**: Administrator privileges (required to load `WinDivert64.sys` and manage WFP filters)
- **Toolchain**:
  - [Rust](https://www.rust-lang.org/tools/install) (Edition 2021) + MSVC Build Tools
  - [Node.js](https://nodejs.org/) (v18+; CI uses Node 24) & `npm`
  - Microsoft Edge WebView2 Runtime (pre-installed on Windows 10/11)
  - Optional: [NSIS 3](https://nsis.sourceforge.io/) if building the `-setup.exe` installer locally (`winget install NSIS.NSIS`)

---

## 4. Build & Run

From the repository root in PowerShell:

```powershell
# 1. Fetch and SHA-256 verify WinDivert 2.2.2 runtime binaries
powershell -ExecutionPolicy Bypass -File scripts\fetch-windivert.ps1

# 2. Fetch and SHA-256 verify the built-in core and GeoIP database
powershell -ExecutionPolicy Bypass -File scripts\fetch-mihomo.ps1

# 3. Install frontend dependencies and build the UI
npm --prefix ui install
npm --prefix ui run build

# 4. Run automated unit & integration tests
cargo test --workspace

# 5. Build release binaries (produces antlane-service.exe, antlane.exe, and antlane-cli.exe)
cargo build --workspace --release

# 6. Copy runtime binaries and launch elevated daemon + GUI
powershell -ExecutionPolicy Bypass -File scripts\run-dev-elevated.ps1
```

> [!TIP]
> - During development, pass `-InstallService` to register and start the auto-start Windows Service (`AntlaneService`), or `-DebugBuild` to run the debug build:
>   ```powershell
>   powershell -ExecutionPolicy Bypass -File scripts\run-dev-elevated.ps1 -InstallService
>   ```
> - To build full release artifacts locally (Portable ZIP, NSIS `-setup.exe` installer when NSIS is installed, and `SHA256SUMS.txt`), run:
>   ```powershell
>   powershell -ExecutionPolicy Bypass -File scripts\package-release.ps1
>   ```
