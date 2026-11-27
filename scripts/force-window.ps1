# dsh-cua-toggle · CUA 固定流程：前台激活
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File force-window.ps1 -Handle <Chrome窗口句柄十进制>
# 解 Windows 前台锁：AllowSetForegroundWindow + ALT 脉冲 + BringWindowToTop；成功输出 OK i=N，末尾输出 FG=当前前台句柄
param([Parameter(Mandatory=$true)][long]$Handle)
Add-Type @"
using System;using System.Runtime.InteropServices;
public class WForce {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int n);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk,byte sc,uint f,UIntPtr e);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int pid);
}
"@
$h=[IntPtr]$Handle
[void][WForce]::AllowSetForegroundWindow(-1)
[void][WForce]::ShowWindow($h,9)
for($i=0;$i -lt 10;$i++){
  [WForce]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
  [void][WForce]::BringWindowToTop($h)
  [void][WForce]::SetForegroundWindow($h)
  [WForce]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 220
  if([WForce]::GetForegroundWindow() -eq $h){Write-Output ("OK i="+$i);break}
}
Write-Output ("FG="+[WForce]::GetForegroundWindow().ToInt64())