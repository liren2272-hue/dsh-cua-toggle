# dsh-cua-toggle · 桌面状态快照/恢复（CUA 收工后把桌面还给用户）
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File desktop-state.ps1 -Mode snapshot -Out <json>
#       powershell -NoProfile -ExecutionPolicy Bypass -File desktop-state.ps1 -Mode restore  -In  <json>
# 输出: 一行 JSON，形如 {"ok":true,"mode":"snapshot","foreground":{"handle":..,"title":".."},"windows":[...]}
param(
  [Parameter(Mandatory=$true)][ValidateSet('snapshot','restore')][string]$Mode,
  [string]$Out,
  [string]$In,
  [switch]$NoFocus
)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class WState {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int pid);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte sc, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int idx);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowTextW(h, sb, 512); return sb.ToString(); }
  public static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassNameW(h, sb, 256); return sb.ToString(); }
  public static List<IntPtr> TopLevel() {
    var list = new List<IntPtr>();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h)) return true;
      long ex = (uint)GetWindowLongW(h, -20);
      if ((ex & 0x80L) != 0) return true;
      if (Title(h).Length == 0) return true;
      list.Add(h); return true;
    }, IntPtr.Zero);
    return list;
  }
  public static bool Focus(IntPtr h) {
    if (h == IntPtr.Zero || !IsWindow(h)) return false;
    AllowSetForegroundWindow(-1);
    if (IsIconic(h)) ShowWindow(h, 9);
    for (int i = 0; i < 10; i++) {
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      BringWindowToTop(h);
      SetForegroundWindow(h);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
      System.Threading.Thread.Sleep(60);
      if (GetForegroundWindow() == h) return true;
    }
    return GetForegroundWindow() == h;
  }
}
"@
function Take-Snapshot {
  $fg = [WState]::GetForegroundWindow()
  $wins = @()
  foreach ($h in [WState]::TopLevel()) {
    $r = New-Object 'WState+RECT'
    if (-not [WState]::GetWindowRect($h, [ref]$r)) { continue }
    $procId = [uint32]0
    [void][WState]::GetWindowThreadProcessId($h, [ref]$procId)
    $pname = ''
    try { $pname = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { $pname = '' }
    $wins += [ordered]@{
      handle = $h.ToInt64(); title = [WState]::Title($h); class = [WState]::Cls($h);
      pid = $procId; process = $pname;
      x = $r.Left; y = $r.Top; w = ($r.Right - $r.Left); h = ($r.Bottom - $r.Top);
      minimized = [WState]::IsIconic($h); maximized = [WState]::IsZoomed($h)
    }
  }
  return [ordered]@{
    version = 1; capturedAt = (Get-Date).ToUniversalTime().ToString('o');
    foreground = [ordered]@{ handle = $fg.ToInt64(); title = $(if ($fg -ne [IntPtr]::Zero) { [WState]::Title($fg) } else { '' }) };
    windows = $wins
  }
}
if ($Mode -eq 'snapshot') {
  if (-not $Out) { Write-Output '{"ok":false,"error":"snapshot requires -Out"}'; exit 2 }
  $snap = Take-Snapshot
  $json = $snap | ConvertTo-Json -Depth 6 -Compress
  $dir = Split-Path -Parent $Out
  if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  [IO.File]::WriteAllText($Out, $json, (New-Object System.Text.UTF8Encoding($false)))
  Write-Output $json
  exit 0
}
if (-not $In) { Write-Output '{"ok":false,"error":"restore requires -In"}'; exit 2 }
if (-not (Test-Path $In)) { Write-Output '{"ok":false,"error":"snapshot file not found"}'; exit 3 }
$snap = [IO.File]::ReadAllText($In, (New-Object System.Text.UTF8Encoding($false))) | ConvertFrom-Json
$moved = @(); $restored = 0; $missing = @()
foreach ($w in $snap.windows) {
  $h = [IntPtr][long]$w.handle
  if (-not [WState]::IsWindow($h)) { $missing += $w.title; continue }
  $r = New-Object 'WState+RECT'
  if (-not [WState]::GetWindowRect($h, [ref]$r)) { continue }
  if ($r.Left -ne $w.x -or $r.Top -ne $w.y -or ($r.Right - $r.Left) -ne $w.w -or ($r.Bottom - $r.Top) -ne $w.h) {
    if ($w.maximized) { [void][WState]::ShowWindow($h, 3) }
    elseif ($w.minimized) { [void][WState]::ShowWindow($h, 6) }
    else {
      [void][WState]::ShowWindow($h, 9)
      [void][WState]::SetWindowPos($h, [IntPtr]::Zero, [int]$w.x, [int]$w.y, [int]$w.w, [int]$w.h, 0x0004 -bor 0x0010)
    }
    $moved += $w.title
  }
  if ($w.minimized -and -not [WState]::IsIconic($h)) { [void][WState]::ShowWindow($h, 6) }
  $restored++
}
$fgOk = $true
if (-not $NoFocus) {
  $fgHandle = [IntPtr][long]$snap.foreground.handle
  $fgOk = [WState]::Focus($fgHandle)
}
$result = [ordered]@{
  ok = $fgOk; mode = 'restore'; moved = $moved; restored = $restored; missing = $missing;
  foreground = $(if (-not $NoFocus) { [ordered]@{ handle = $snap.foreground.handle; title = $snap.foreground.title; focused = $fgOk } } else { $null });
  currentForeground = [WState]::GetForegroundWindow().ToInt64()
}
Write-Output ($result | ConvertTo-Json -Depth 5 -Compress)