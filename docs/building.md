<p>
  <a href="../README.md">← 返回 README</a> · <a href="./features.md">完整功能</a> · <a href="./cli.md">CLI 手册</a> · <a href="./security.md">安全机制</a> · <strong>架构与构建</strong> · <a href="./en/building.md">English</a>
</p>

# 工作原理、项目架构与从源码构建

本文档介绍 Antlane 的内部架构、工作区目录说明以及从源码构建与打包发行版的完整步骤。

---

## 1. 工作原理架构图

```mermaid
flowchart LR
    GUI["Antlane GUI (Tauri v2 + React 19)"] <-->|"AntlaneControl / AntlaneUser IPC"| SVC["antlane-service (LocalSystem / Admin)"]
    subgraph CORE["antlane-core 核心引擎"]
        WD["WinDivert 2.2 (TCP/UDP + 透明 DNS 53)"] --> PT["ProcessTree + Nested Job Objects"]
        PT --> SNF["Zero-MITM Sniffer (TLS SNI / HTTP Host)"]
        SNF --> RELAY["TCP / UDP 透明中继、直连绕过与透明 DNS"]
        WSL["WSL 2 Mixed 代理通道"] --> KERNEL
        WFP["WFP 六级内核网络锁 (Persistent BLOCK / Dynamic PERMIT)"]
    end
    SVC --- CORE
    RELAY -->|"SOCKS5 (ATYP=0x03) / 内置 DNS"| KERNEL["内置内核 (订阅 / 分流模板 / 节点组 / 自定义代理)"]
    KERNEL --> REMOTE["远端代理节点 / 出口探测 / 直连出口"]
```

---

## 2. 工作区目录说明

| 路径 | 说明 |
| :--- | :--- |
| [`crates/antlane-common`](../crates/antlane-common) | 共享配置模型（默认应用策略、应用规则、精细进程过滤、副通道分流、按规则 AI 出口风控守护、桌面告警通知偏好、直连白名单、自定义本地代理入口、WSL 代理、多配置方案、自动化、订阅/分流/DNS/备份 v3 结构）、CLI 命令托管清单（`shim.rs`）、IPC 协议、进程血缘与连接诊断数据结构 |
| [`crates/antlane-core`](../crates/antlane-core) | 核心引擎：WinDivert FFI 与批处理拦截器（含副通道分流、精细命令行/CWD 匹配与直连流缓存）、NAT 表、进程树/Job Object 溯源与血缘快照、Zero-MITM 嗅探器、透明 DNS 代理、自定义本地代理入口与 WSL 2 混合代理通道、Windows 防火墙 COM 规则同步、代理流量（含域名归属）、连接诊断与实时连接统计、出口 IP 纯净度与 AI 服务探测、AI 出口风控守护（`exit_guard`）、配置方案注册与切换日志、多条件网络监听与局域网暴露防护、内置内核托管/在线更新与分流模板解析、WFP 六级网络锁管理、DPAPI 持久化与三阶段加密备份恢复 |
| [`crates/antlane-service`](../crates/antlane-service) | 提权后台守护进程与 Windows 服务（`AntlaneService`）、三层 Named Pipe IPC 服务端、自动化协调器、持久化系统日志存储、安全原地更新与服务迁移/卸载版本号同步、CLI 管理命令 |
| [`crates/antlane-cli`](../crates/antlane-cli) | 轻量级控制台入口（`antlane.com`：`antlane run` 透明代理与严格子进程树防泄漏追踪、`antlane shim` 透明 CLI 命令托管管理、`antlane preset list/use` 快捷切换配置方案、`antlane inbound list/url` 管理查询本地入口） |
| [`src-tauri`](../src-tauri) | Tauri v2 桌面外壳（`antlane.exe`）：Windows 11 Mica 窗口材质、轻量模式（关闭销毁 WebView2 与本地界面偏好持久化）、Windows 原生 Toast 告警通知（`notifications.rs`）、CLI 命令托管接口（`shims.rs`）、运行中进程与实例提取（`process_picker.rs`）、双向身份切换与 UAC 服务引导、开机自动启动注册表管理、快捷系统托盘（配置方案与本地入口子菜单、多行状态提示）生命周期、单实例唤醒、Windows `.exe` 与 MSIX 应用包图标提取、GitHub Releases 自动更新检查与下载 |
| [`ui`](../ui) | React 19 + TypeScript + Vite 前端界面（仪表盘、应用规则［含命令托管与本地入口］、分流规则、代理节点、订阅管理、配置方案、自动化、连接日志［含实时连接与进程血缘］、流量统计、系统日志、设置） |
| [`installer`](../installer) | NSIS 3 x64 四语安装与安全卸载脚本（`antlane.nsi`：系统架构与 WebView2 检测、`AntlaneService` 注册与路径迁移、驱动 / WFP / 自定义入口防火墙规则安全清理） |
| [`scripts`](../scripts) | 辅助脚本：`fetch-windivert.ps1`（下载校验 WinDivert 2.2.2）、`fetch-mihomo.ps1`（下载校验内置内核与 `geoip.metadb` / `geoip.dat` / `geosite.dat` 数据库）、`run-dev-elevated.ps1`（一键提权启动）与 `package-release.ps1`（PE 运行时依赖校验、构建便携包、NSIS 安装包与校验清单） |

---

## 3. 运行与构建前置条件

- **操作系统**：Windows 10 / 11（x64）
- **运行权限**：管理员权限（用于加载 `WinDivert64.sys` 驱动与管理 WFP 内核规则）
- **编译环境**：
  - [Rust 工具链](https://www.rust-lang.org/tools/install)（Edition 2021）及 MSVC Build Tools
  - [Node.js](https://nodejs.org/)（v18+，CI 使用 Node 24）与 `npm`
  - Microsoft Edge WebView2 Runtime（Windows 10/11 通常已预装）
  - 可选：[NSIS 3](https://nsis.sourceforge.io/)（如需本地打包 `-setup.exe` 安装程序，可通过 `winget install NSIS.NSIS` 安装）

---

## 4. 构建与启动步骤

在项目根目录打开 PowerShell 依次执行：

```powershell
# 1. 下载并校验 WinDivert 2.2.2 运行时二进制文件（包含 SHA-256 校验）
powershell -ExecutionPolicy Bypass -File scripts\fetch-windivert.ps1

# 2. 下载并校验内置内核与 GeoIP 数据库（包含 SHA-256 校验）
powershell -ExecutionPolicy Bypass -File scripts\fetch-mihomo.ps1

# 3. 安装前端依赖并构建 UI 静态资源
npm --prefix ui install
npm --prefix ui run build

# 4. 运行自动化单元测试与集成测试
cargo test --workspace

# 5. 编译 Release 版本服务、桌面端与 CLI 启动器（生成 antlane-service.exe、antlane.exe 与 antlane-cli.exe）
cargo build --workspace --release

# 6. 复制运行时文件并提权启动后台守护引擎 + GUI
powershell -ExecutionPolicy Bypass -File scripts\run-dev-elevated.ps1
```

> [!TIP]
> - 开发调试时，若希望直接注册开机自启 Windows 服务可附加 `-InstallService`，若运行 Debug 构建可附加 `-DebugBuild`：
>   ```powershell
>   powershell -ExecutionPolicy Bypass -File scripts\run-dev-elevated.ps1 -InstallService
>   ```
> - 如需在本地构建完整发行产物（便携版 ZIP、NSIS `-setup.exe` 安装包与 `SHA256SUMS.txt`），可执行：
>   ```powershell
>   powershell -ExecutionPolicy Bypass -File scripts\package-release.ps1
>   ```
