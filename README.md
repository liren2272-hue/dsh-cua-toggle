# @local/dsh-cua-toggle

对话页眉上的 **Computer Use 自动批准开关**：开=本对话调用 Computer Use 不再弹批准框；关=新的调用仍会请求批准。开关状态现在与 DSH 原生「允许 CUA」授权双向同步。

## 工作原理

1. **宿主半 `index.js`**：在 `user-questions/request` waterfall 上以 `{prepend:true, global:true}` 注册 answerer，只认领 `cua-app-access` / `cua-system-input` 两个 approval 问题。开关开启时返回 `{answers:[{id, selected:[intent.approve]}]}` 直接认领（内置批准卡片收不到请求）；关闭时 `next()` 放行。这与 DSH 自带 `dsh-cua-mcp` 的 consent answerer 是同一机制，会产生真实会话授权（CuaPermissionStore 写 `decision:'allow'`）。
2. **原生授权同步**：宿主半只读镜像 CUA 的 profile domain 快照（`<DSH_HOME>/storages/cua_permissions_<sha256(profile)>.json`），解析 `decision:'allow'` 的会话授权、`always` 持久授权、`revoked`/`revision`，用 750ms 轮询检测变化。原生批准卡片被用户直接点「Allow for this session」或「Always allow」时，`next()` 结算也被监听并回写。反向：原生授权被撤销或会话授权消失，开关自动变 OFF。手动 OFF 只关闭本插件的自动批准，**不会**伪装撤销原生授权；已存在的原生授权仍有效，除非用户自己撤销。
3. **状态**：按 sessionId 存在 `<DSH_HOME>/dsh-cua-toggle/state.json`（或 `<profile>/data/dsh-cua-toggle/state.json`），刷新页面后保留。
4. **客户端半 `client.js`**：注册到 `conversation.session.header.utilities` slot，`order:-30`（文件夹按钮 -20），排在其左侧。开关通过同源 `fetch` 读写宿主 `/dsh-cua-toggle/state` 路由；页面可见时 1000ms 轻量轮询，并在窗口聚焦、标签页可见、`connection/reset` 时立即刷新。

## 视觉

复用 `--dsw-alias-*` 令牌与 session-folders 的 24px 按钮同高，自动适配昼夜主题。开关关闭时灰色轨道、开启时品牌色轨道 + 滑块位移。

## 安装

用 `plugin_manager install_bundle`，target 为本插件绝对目录；装完 `set_plugin(enabled:true)` 触发 recompose 即可，无需重启 DSH。

## CUA 固定流程（自包含资源）

本插件随附 Windows 下 cua 实战沉淀的 SOP 与脚本，全部自包含在本插件目录内，不依赖外部文件：

- `references/cua-sop.md`：十大坑与解法、五个固定 SOP（前台激活、JS 注入回读、beforeunload 恢复、ComfyUI 连线/widget 修复、真实验证防误判）。
- `scripts/force-window.ps1 -Handle <句柄>`：解 Windows 前台锁（AllowSetForegroundWindow + ALT 脉冲）。
- `scripts/nav-recover.ps1 -Handle <句柄> -Url <URL>`：beforeunload 对话框恢复与导航。

用途：在 Windows 上用 cua 接管 Chrome/ComfyUI 等 GUI 时，按 playbook 直接取脚本，避免重复踩「前台锁 / javascript: 被剥离 / 探测 JS 破坏页面 / 旧任务误判成功」等坑。这些是参考资料与工具脚本，不改变本开关插件的既有逻辑（零回归）。

### 桌面状态还原（CUA 收工规则）

Computer Use 跑在用户真实桌面上，会抢前台、挪窗口。本插件在开关 ON 时给每次 `cua_run_code` 包一层：**执行前快照 → 执行后还原**。

- `scripts/desktop-state.ps1 -Mode snapshot -Out <json>`：枚举可见顶层窗口（跳过 toolwindow），记录句柄、标题、类名、pid、进程名、矩形、最小化/最大化，以及当前前台窗口。
- `scripts/desktop-state.ps1 -Mode restore -In <json>`：还原每个仍在的窗口的矩形与最大/最小化状态，最后用 `AllowSetForegroundWindow(-1)` + ALT 脉冲 + `BringWindowToTop` + `SetForegroundWindow` 最多重试 10 次把前台还给原窗口；输出一行 JSON `{ok,mode,moved,restored,missing,foreground,currentForeground}`。
- 快照文件按会话落在 `%TEMP%\dsh-cua-toggle\desktop-<sessionId>.json`；PowerShell 有 20s 超时，卡死也不会拖住 CUA 程序。
- 失败只写 trace（`desktop:snapshot-failed` / `desktop:restore-failed`），不阻断 CUA 本身。
- 规则同样写进 `references/cua-sop.md` 的 SOP-6：CUA 必须先取完证、再还原桌面，且不许关用户的窗口。

### v1.1.0（2026-11-28）

- 新增自包含的 CUA 固定流程 playbook（`references/cua-sop.md`）与两个参数化脚本（`scripts/force-window.ps1`、`scripts/nav-recover.ps1`）；仅资源与文档变更，开关逻辑与 existing JS 未改。
