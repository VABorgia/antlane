<p>
  <a href="../README.md">← 返回 README</a> · <a href="./features.md">完整功能</a> · <strong>CLI 手册</strong> · <a href="./security.md">安全机制</a> · <a href="./building.md">架构与构建</a> · <a href="./en/cli.md">English</a>
</p>

# 命令行运行（`antlane run`）与后台服务管理

本文档提供 `antlane.com`（`run` / `shim` / `preset` / `inbound`）与 `antlane-service.exe` 的完整参数参考、使用建议与紧急解锁方法。

---

## 1. 使用 `antlane run` 为任意命令行程序透明代理

通过 `antlane.com`（安装版可选择自动加入系统 `PATH`，`antlane.exe run` 同样兼容），无需提前添加永久规则，即可直接以会话级透明代理运行任意程序及其子进程树：

```powershell
antlane run [ANTLANE_OPTIONS...] [--] <COMMAND> [COMMAND_ARGS...]
```

- **参数边界规则**：仅位于 `<COMMAND>`（或 `--`）之前的参数归 `antlane run` 解析；遇到目标命令或 `--` 后立即停止解析，其后所有参数（包括 `-h`、`-p`、`-t`、`-v` 等）原样透传给 `.exe`/`.com` 程序。若目标为 `.bat`/`.cmd` 批处理脚本，将通过 `cmd.exe /d /v:off /s /c` 隔离环境变量展开并用批处理规则引用，且为防二次解析歧义会拒绝包含 `"`、`%`、`CR`/`LF` 的参数（建议改用 `.exe` 或 `powershell.exe -File`）。
- **权限、子进程、严格边界与本地记录说明**：普通用户与管理员均可直接使用；不修改 `config.json` 与持久化 WFP 网络锁，已有管理员应用规则始终优先。默认前台模式返回主进程退出码，若主进程先行退出，服务会继续保持存活子进程的代理与严格策略直至整棵子进程树退出（需要等待子进程树退出再返回可加 `--wait-children`）。开启 `--fail-closed` / `--strict` 时会独立强制阻断 IPv6 直连泄漏、若被不兼容的持久化规则（如 `DIRECT`、包含已启用可直连副通道分流或直连类切备目标的规则）覆盖则拒绝启动，并通过服务持有的 `KILL_ON_JOB_CLOSE` 内核作业绑定目标进程树（若服务停止、关闭引擎或异常退出，系统将自动中止严格会话进程树以防直连泄漏；如需跨重启或离线持久化网络锁，请在桌面端配置启用 Kill Switch 的持久化规则）。注意：**临时会话并非无痕运行**，代理流量仍会记录到本地 `traffic_stats.json`（保留 65 天，含程序名称、可执行文件路径、域名统计、上传/下载流量、连接次数与所用代理；普通用户查询时隐藏应用与域名明细，管理员可查看）及内存连接日志。从 `v0.8.0` 及更早版本首次升级时，推荐使用新版 `-setup.exe` 安装程序以一步释放 `antlane.com` 并配置系统 `PATH`；若通过旧版应用内更新器直接升级后缺少 `antlane.com`，可在 **设置 → 补全 CLI 入口** 中一键校验补全（期间亦可直接使用 `antlane.exe run`）。

| `antlane run` 参数 | 说明 |
| :--- | :--- |
| `-t, --target <GROUP_OR_NODE>` | 临时绑定内置内核策略组或代理节点（与 `-p` 互斥） |
| `-p, --proxy <NAME_OR_ID>` | 临时绑定已配置的独立代理服务器名称或 UUID（与 `-t` 互斥） |
| `--no-children` | 仅代理目标主进程，不继承到衍生子进程 |
| `-d, --detach` | 后台启动后立即返回（退出码 `0`），服务将在进程树退出后自动清理会话 |
| `--wait-children` | 等待主进程及其全部子进程退出后再返回（与 `-d` / `--no-children` 互斥） |
| `--fail-closed, --strict` | 开启会话级严格防泄漏：禁用 `DIRECT` 回退、独立阻断 IPv6、冲突持久规则拒绝启动并绑定服务退出保护作业 |
| `--allow-quic` | 允许本次会话使用 QUIC（UDP 443） |
| `--bypass-tailscale` | 放行 Tailscale 网段直连 |
| `--bypass-lan` | 放行 Antlane 全局局域网/NAS 直连白名单 |
| `-C, --cwd <DIR>` | 指定目标程序的工作目录 |
| `-v, --verbose` | 将会话、路由与退出诊断信息输出到 `stderr` |
| `-q, --quiet` | 静默模式，抑制非致命警告提示（与 `-v` 互斥） |
| `--dry-run` | 仅解析参数、定位命令并向服务校验策略，不实际启动目标进程（默认隐藏目标命令参数） |
| `--show-args` | 与 `--dry-run` 联用，明文显示目标命令参数（可能包含凭据/Token） |
| `-h, --help` | 显示 `antlane run` 帮助信息 |

```powershell
# 示例：透传目标程序自身的 -v / --proxy / -h 参数
antlane run -t Japan curl -v --proxy http://ignored.local https://api.ip.sb

# 示例：严格防泄漏模式等待整棵子进程树退出
antlane run --fail-closed --wait-children cmd /c "git pull && npm install"

# 示例：目标程序名以 '-' 开头时使用 `--` 显式分隔
antlane run -p MyProxy -- -custom-tool.exe --help
```

> [!TIP]
> **CLI 工具（如 Claude Code、Codex）使用建议**：
> - 如需配置持久化应用规则 + WFP 离线网络锁，优先使用**原生独立 `.exe` 安装**。出于 `LocalSystem` 服务的信任边界与开机一致性考虑，Antlane 仅对 Windows 默认共享 CLI 目录（如 `%USERPROFILE%\.local\bin`、`.cargo\bin`、`%LOCALAPPDATA%\Volta\bin`、`scoop\shims` 等）、管理员配置的系统级 `HKLM` 环境变量路径以及可识别的包管理器目录特征（Cargo / Scoop / Volta / Chocolatey / npm / pnpm / Go / Bun）自动跳过同级 `.exe` 扫描；若自定义多工具混放目录不在上述范围内，建议将其单独放置、关闭同级目录扫描，或改用开启严格模式的 **命令托管（`antlane shim add <名称> --strict`）** / `antlane run --fail-closed <命令>`。
> - 对于通过 **npm / 脚本包装器**（`.cmd` → `node.exe` → `node_modules`）安装或存在多层子进程跳转的 CLI 工具，推荐使用 **透明 CLI 命令托管** 并显式传入 `--strict`（`antlane shim add <名称> --strict`，免去每次手动加前缀；注意普通托管默认**不开启**严格模式），或使用 `antlane run --fail-closed <命令>` 启动：整棵子进程树才会隔离继承代理并绑定服务持有的内核 `KILL_ON_JOB_CLOSE` 防泄漏作业，无需锁定全局共享的 `node.exe`。
> - 若确实需要为某个特定 `node.exe` / `python.exe` 等共享运行时实例创建应用规则，请启用 **精细进程过滤（命令行 / 工作目录）** 以避免影响其他脚本；此类过滤规则仅在运行时生效，不安装映像级持久 WFP 网络锁。

---

## 2. 使用 `antlane shim` 管理透明 CLI 命令托管

通过 `antlane.com`（或在桌面端 **「应用规则 → 命令托管」**）可为常用 CLI 创建 `<名称>.exe` 托管入口（普通用户与管理员均可使用），启用用户 `PATH` 并重新打开终端后，直接输入原命令名即可经 Antlane 透明代理运行：

| 命令 | 说明 |
| :--- | :--- |
| `antlane shim add <名称> [选项]` | 创建托管命令并生成 `<名称>.exe`（省略 `--command` 时自动检测目标；常用选项：`-t/--target`、`-p/--proxy`、`--strict`、`--no-children`、`--allow-quic`、`--bypass-tailscale`、`--bypass-lan`、`-C/--cwd`、`--extra-arg`、`--force`） |
| `antlane shim edit <名称> [选项]` | 修改已有托管命令配置（支持 `--clear-route` / `--clear-cwd` / `--clear-extra-args`） |
| `antlane shim enable <名称>` / `disable <名称>` / `remove <名称>` | 启用代理模式、切换为直通模式，或移除托管命令及其入口二进制文件 |
| `antlane shim list [--json]` | 列出所有已配置的托管命令及其状态 |
| `antlane shim path [status\|enable\|disable]` | 查询或管理用户 `PATH`（`HKCU\Environment\Path`）中的托管目录 |
| `antlane shim sync` | 将所有托管命令二进制同步到当前 Antlane CLI 版本 |
| `antlane shim doctor [--json]` | 体检用户 `PATH` 顺序、`HKLM` 系统 `PATH` 遮蔽、目标命令解析与 SHA-256 哈希一致性 |

```powershell
# 示例：启用用户 PATH（新终端生效）
antlane shim path enable

# 示例：为 claude 创建严格防泄漏命令托管并绑定日本节点/策略组
antlane shim add claude --strict -t Japan

# 示例：检查托管命令健康状态与 PATH 遮蔽风险
antlane shim doctor
```

---

## 3. 使用 `antlane preset` 快速查看与切换配置方案

通过 `antlane.com`（或 `antlane.exe preset`）可在命令行或脚本中查看和切换配置方案（普通用户仅可切换管理员已授权允许普通用户切换的方案）：

| 命令 | 说明 |
| :--- | :--- |
| `antlane preset list` | 列出所有配置方案及当前激活状态 |
| `antlane preset use <NAME_OR_ID>` | 按方案名称或 UUID 切换当前激活的配置方案 |

---

## 4. 使用 `antlane inbound` 查询自定义本地代理入口

通过 `antlane.com`（或 `antlane.exe inbound`）可查询已配置的本地代理入口及其防火墙同步状态与连接地址：

| 命令 | 说明 |
| :--- | :--- |
| `antlane inbound list [--json]` | 列出默认 Mixed 端口及所有自定义本地代理入口的监听与防火墙状态 |
| `antlane inbound url <NAME_OR_ID>` | 按入口名称或 UUID 输出对应的代理连接地址 |

---

## 5. `antlane-service.exe` 后台服务与紧急解锁

`antlane-service.exe` 提供完整的后台与系统服务管理子命令（涉及内核操作或系统服务管理时需以管理员权限运行）：

| 命令 | 功能说明 |
| :--- | :--- |
| `antlane-service.exe daemon` | 以后台守护模式运行核心引擎（默认参数） |
| `antlane-service.exe install-service` | 注册并启动 `AntlaneService` Windows 服务（`LocalSystem` 权限，开机自启并配置崩溃自动重启） |
| `antlane-service.exe start-service` | 启动已安装的 `AntlaneService` 服务 |
| `antlane-service.exe uninstall-service` | 停止并卸载 `AntlaneService` 服务，同时清理持久化的 WFP 内核封锁规则 |
| `antlane-service.exe status` | 通过 Named Pipe IPC 查询当前引擎与诊断状态（输出 JSON） |
| `antlane-service.exe stop` | 通过 IPC 优雅停止正在运行的守护进程 |
| `antlane-service.exe wfp-status` | 查询当前生效的 Antlane WFP 内核规则（输出 JSON） |
| `antlane-service.exe unlock-all` | **紧急解除**：清除所有持久化的 Antlane WFP 拦截规则，并持久化关闭所有配置方案的 Kill Switch、禁用已启用的 `Block` 规则、将默认阻断策略重置为直连及停用网络自动化 |

> [!WARNING]
> **紧急解除网络锁**：当目标应用因开启了「内核网络锁」且服务处于离线/异常状态而无法联网时，您可以通过以下任一方式立即恢复联网：
> 1. 在桌面端进入 **「设置」** → 点击 **「紧急解除网络锁」**；
> 2. 在**管理员权限**的 PowerShell 中按您的安装方式选择**其中一条**执行：
>
>    标准安装版（默认安装目录）：
>    ```powershell
>    & "C:\Program Files\Antlane\antlane-service.exe" unlock-all
>    ```
>
>    绿色便携版（在解压目录下执行，如 `D:\Tools\Antlane\`）：
>    ```powershell
>    .\antlane-service.exe unlock-all
>    ```
>
>    从源码构建（在仓库根目录执行）：
>    ```powershell
>    .\target\release\antlane-service.exe unlock-all
>    ```
>
> **影响范围与恢复方式**：该操作除清除所有持久化 WFP 拦截规则外，还会将以下修改持久化写入配置：**关闭所有配置方案中的 Kill Switch、禁用已启用的 `Block` 规则、将默认 `Block` 应用策略重置为 `Direct`（直连）、并停用网络自动化**（保留局域网暴露防护）。恢复联网后，请前往桌面端重新开启所需方案的 Kill Switch / `Block` 规则、默认策略与网络自动化，或从备份/快照还原配置。
