# CUA 固定流程 Playbook（Windows + Chrome + ComfyUI 实战沉淀）

> 本文件是 dsh-cua-toggle 插件内的自包含参考。来源：2026-11-28 用 cua 修复 ComfyUI「填词写歌」工作流 GUI 的实战。所有脚本片段均已收进本插件 `scripts/`，不依赖插件目录外的文件。

## 环境基线
- Windows；`cua.getCapabilities()`：`platform=windows`、`keyboard=['window']`、`systemInput=false`、`browser=false`、`sessionLocked=false`。
- 所有 cua 调用必须包在 `tools.cua_run_code` 里，内部用 `globalThis.chromeApp` 取 app 对象。
- 每个 `run_code` 首行写 `// plan:`，说明本次 dispatch 形状；独立只读操作放同一 `Promise.all`，有依赖的作为第二个 `await`。
- 窗口用稳定 `windowId`；点击前先 `getScreenshot()` 拿绝对坐标，避免 `getAccessibilityTree` 大参数超时。

## 十大坑与解法
1. **前台锁**：点击/键盘全 `FOREGROUND_REQUIRED`/`DENIED` → 先跑 `scripts/force-window.ps1 -Handle <句柄>`，再在**同一轮** cua 内完成全部操作。
2. **PowerShell 控制台抢前台**：`ops_bash` 跑 PS 时控制台抢焦点 → 脚本用 `AllowSetForegroundWindow`+ALT 脉冲把焦点还给 Chrome；或该轮**纯 cua 不夹 bash**。
3. **`javascript:` 被 paste 剥离**：粘贴会变 Google 搜索 → 必须 `typeText` **逐字键入** `javascript:` 前缀。
4. **页面被探测JS破坏**：`document.body.textContent=...` 把页面变纯文本并触发 Chrome `beforeunload` 对话框卡前台 → 绝不改写 body；状态回读走 `document.title`；已破坏则跑 `scripts/nav-recover.ps1 -Handle <句柄> -Url <URL>`。
5. **`graphToPrompt()` 抛错**：残缺 graph 上报 `TypeError` → 探测断线用自写循环，不调它。
6. **新版前端不读磁盘工作流**：ComfyUI 0.43.0 工作流存浏览器 localStorage，`fetch('/user/default/workflows/xxx.json')` 404/0字节 → 直接在 `app.graph` 里改，别指望改磁盘 JSON。
7. **widget 值整体错位**：报「无效输入 node」、参数串位 → widget 值数组必须含 `seed` 的 `control_after_generate` 占位；断开误连到 widget 输入的 link。
8. **误判旧任务为成功**：只等几秒就宣称成功 → 必须核对**新任务 ID + 产物 mtime + 界面播放器**，三者一致才算。
9. **多标签抢焦点/树超时**：Tab 项 id 漂移、`getAccessibilityTree` 超时 → 用截图+像素坐标点击，不依赖树。
10. **窗口对象混淆**：`getWindow` 报 `WINDOW_CHANGED` → 固定唯一 `windowId`，操作前确认 `getWindows()` 标题。

## 固定 SOP
### SOP-1 前台激活 + 同轮操作
1. `ops_bash` 跑 `scripts/force-window.ps1 -Handle <Chrome句柄>`（如 263658），输出 `OK i=0` 且末行 `FG=<句柄>` 即成功。
2. 立即在同一轮 `cua_run_code` 完成全部 JS 注入/点击/保存。
3. 失败模式：若输出 `FG=<别的句柄>` 说明抢焦点失败，重跑一次。

### SOP-2 JS 注入与状态回读
- 注入：`click(地址栏)` → `Ctrl+A` → `typeText('javascript:void(function(){...})()')` → `Enter`。
- 回读：结果写进 `document.title`（如 `title='LNK_13'`），再读 `getWindows()[0].title`；**不要**用 `document.body.textContent`。
- 断线探测模板（安全，不调 graphToPrompt）：
```js
javascript:void(function(){try{var g=app.graph;var s='N'+g.nodes.length+';';for(var i=0;i<g.nodes.length;i++){var n=g.nodes[i];var bad=[];for(var j=0;j<(n.inputs||[]).length;j++){var x=n.inputs[j];if(x.link==null&&!x.widget)bad.push(x.name)}s+=n.id+':'+(bad.join('/')||'OK')+'|'}document.title=s.slice(0,100)}catch(e){document.title='EX'+String(e.message||e).slice(0,45)}})()
```
- 重建连线：按 `n.type` 找节点，`a.connect(0, b, inputIndex)` 幂等连接。

### SOP-3 beforeunload 对话框恢复
跑 `scripts/nav-recover.ps1 -Handle <句柄> -Url http://127.0.0.1:8188/`，输出 `FG=<句柄>` 即恢复。

### SOP-4 ComfyUI GUI 连线/widget 修复
1. SOP-1 激活 → SOP-2 探测断线。
2. JS 在 `app.graph` 重建全部连线；设异常 widget 输入的 `input.link=null`。
3. 按语义重设 widget 值（务必含 `control_after_generate:'fixed'`）。
4. 再探测零断线 → 点画布 → `Ctrl+S` 保存 → 点运行。
5. 磁盘用 Python 同步：`json.load` → 过滤有效 link（`len==6 且前两字段为 int`）→ 备份 → `json.dump`。

### SOP-5 真实验证（防误判）
1. 点运行后看标题出现实时进度（如 `[22%] TextEncodeAceStepAudio1.5`）。
2. 等待足够长（> 曲目时长）。
3. 查 `history?max_items=6`，**新增**任务 ID + `status=success` + 产物 filename。
4. 核对产物 mtime 在点运行之后，界面节点显示播放器时长。三者缺一不可。

### SOP-6 收工即还原桌面（硬规则）

CUA 用的是用户的真实桌面：它会抢前台、挪窗口、把别的应用压到后面。**规则：CUA 在取完全部证据、程序结束之前，必须把桌面恢复成它接手时的样子。**

1. **先取证再还原**：截图/读树/回读状态全部做完，最后一步才还原；中途还原会让后续取证对不上坐标。
2. **还原什么**：窗口位置与大小（含最大化/最小化状态）、前台窗口句柄、被 CUA 挪动过的窗口。不要关用户的应用、不要关标签页。
3. **插件已自动兜底**：本对话开关 ON 时，`cua_run_code` 每次执行前自动快照桌面、执行后自动还原（`scripts/desktop-state.ps1`）。所以**不要**在程序里手动再挪一次；但手动改过的窗口（例如把 Chrome 拖到副屏）也包含在快照里，会被一并还原。
4. **前台抢不回来**：Windows 前台锁会让 `SetForegroundWindow` 失败；`desktop-state.ps1` 已用 `AllowSetForegroundWindow(-1)` + ALT 脉冲重试最多 10 次。仍失败就如实报告「前台未能还原」，不要谎称成功。
5. **不要用关窗口来「收拾现场」**：关掉用户本来开着的窗口属于破坏，不是还原。

## 插件内资源清单
- `scripts/force-window.ps1` — 参数化前台激活。
- `scripts/nav-recover.ps1` — 参数化 beforeunload 恢复与导航。
- `references/cua-sop.md` — 本 playbook。