# dsh-cua-toggle · CUA 固定流程：beforeunload 对话框恢复 + 导航
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File nav-recover.ps1 -Handle <窗口句柄> -Url <目标URL>
# 场景：探测JS把页面改成 document.body.textContent 后触发 Chrome「重新加载/离开此网站？」卡前台，用 SendKeys 确认并导航回来
param([Parameter(Mandatory=$true)][long]$Handle,[string]$Url="http://127.0.0.1:8188/")
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace WNav -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'
$chrome=[IntPtr]$Handle
for($i=0;$i -lt 6;$i++){ if([WNav.U]::GetForegroundWindow() -eq $chrome){break}; [System.Windows.Forms.SendKeys]::SendWait("{ENTER}"); Start-Sleep -Milliseconds 500 }
[void][WNav.U]::SetForegroundWindow($chrome); Start-Sleep -Milliseconds 300
[System.Windows.Forms.SendKeys]::SendWait("^l"); Start-Sleep -Milliseconds 250
[System.Windows.Forms.SendKeys]::SendWait($Url); Start-Sleep -Milliseconds 250
[System.Windows.Forms.SendKeys]::SendWait("{ENTER}"); Start-Sleep -Seconds 5
for($i=0;$i -lt 4;$i++){ if([WNav.U]::GetForegroundWindow() -eq $chrome){break}; [System.Windows.Forms.SendKeys]::SendWait("{ENTER}"); Start-Sleep -Milliseconds 500 }
[void][WNav.U]::SetForegroundWindow($chrome); Start-Sleep -Milliseconds 300
Write-Output ("FG="+[WNav.U]::GetForegroundWindow().ToInt64())