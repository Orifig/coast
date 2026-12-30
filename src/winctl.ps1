# Claude Agent - Windows control host.
# Started once by the app. Reads one JSON command per line on stdin and
# writes one JSON reply per line on stdout. Coordinates here are always
# real (physical) screen pixels; scaling happens in computer.js.

$ErrorActionPreference = 'Stop'

$cs = @'
using System;
using System.IO;
using System.Threading;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

public static class WinCtl {
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    // The window in front: 6 = minimize (hide to the taskbar), 3 = maximize, 9 = restore.
    public static bool ShowFront(int cmd) { return ShowWindow(GetForegroundWindow(), cmd); }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, System.Text.StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    // Window class of the window in front: "Progman"/"WorkerW" = the desktop, "Shell_TrayWnd" = the taskbar.
    public static string FrontClass() { var h = GetForegroundWindow(); if (h == IntPtr.Zero) return ""; var sb = new System.Text.StringBuilder(256); GetClassNameW(h, sb, 256); return sb.ToString(); }
    // Bring a window to the front (restores it if minimized). A tap of Alt lets a background helper do this.
    public static bool Bring(long hwnd) { var h = new IntPtr(hwnd); if (IsIconic(h)) ShowWindow(h, 9); keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); return SetForegroundWindow(h); }
    [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
    // WM_APPCOMMAND straight to one app's window (works even when another app is in front).
    public static void AppCommand(long hwnd, int cmd) { var h = new IntPtr(hwnd); SendMessageW(h, 0x0319, h, new IntPtr(cmd << 16)); }
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion U; }

    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint KEYUP = 0x2, UNICODE = 0x4, EXTENDED = 0x1;
    const uint M_LDOWN = 0x2, M_LUP = 0x4, M_RDOWN = 0x8, M_RUP = 0x10, M_MDOWN = 0x20, M_MUP = 0x40, M_WHEEL = 0x800, M_HWHEEL = 0x1000;

    public static int Width, Height;

    public static string Init() {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        try { SetProcessDPIAware(); } catch { }
        Width = GetSystemMetrics(0);
        Height = GetSystemMetrics(1);
        return Width + "x" + Height;
    }

    static void Send(INPUT[] inputs) {
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Length) throw new Exception("SendInput was blocked (error " + Marshal.GetLastWin32Error() + "). An admin window may be in front.");
    }

    static INPUT Mouse(uint flags, uint data) {
        INPUT i = new INPUT(); i.type = INPUT_MOUSE;
        i.U.mi.dwFlags = flags; i.U.mi.mouseData = data;
        return i;
    }

    static bool IsExtended(int vk) {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D
            || vk == 0x6F || vk == 0x90 || vk == 0x2C || vk == 0xA3 || vk == 0xA5 || (vk >= 0xAD && vk <= 0xB3);
    }

    static INPUT Key(int vk, bool up) {
        INPUT i = new INPUT(); i.type = INPUT_KEYBOARD;
        i.U.ki.wVk = (ushort)vk;
        i.U.ki.dwFlags = (up ? KEYUP : 0) | (IsExtended(vk) ? EXTENDED : 0);
        return i;
    }

    static INPUT Uni(char c, bool up) {
        INPUT i = new INPUT(); i.type = INPUT_KEYBOARD;
        i.U.ki.wScan = c;
        i.U.ki.dwFlags = UNICODE | (up ? KEYUP : 0);
        return i;
    }

    public static string Screenshot(int x, int y, int w, int h, int outW, int outH) {
        using (Bitmap full = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
            using (Graphics g = Graphics.FromImage(full)) {
                g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
            }
            using (Bitmap small = new Bitmap(outW, outH, PixelFormat.Format24bppRgb)) {
                using (Graphics g = Graphics.FromImage(small)) {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.DrawImage(full, 0, 0, outW, outH);
                }
                using (MemoryStream ms = new MemoryStream()) {
                    small.Save(ms, ImageFormat.Png);
                    return Convert.ToBase64String(ms.ToArray());
                }
            }
        }
    }

    static ImageCodecInfo jpegCodec;
    // Fast JPEG frame for the live view (kept only in memory by the app).
    public static string Frame(int w, int h, int outW, int outH, long quality) {
        if (jpegCodec == null) foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpegCodec = c;
        using (Bitmap full = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
            using (Graphics g = Graphics.FromImage(full)) {
                g.CopyFromScreen(0, 0, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
            }
            using (Bitmap small = new Bitmap(outW, outH, PixelFormat.Format24bppRgb)) {
                using (Graphics g = Graphics.FromImage(small)) {
                    g.InterpolationMode = InterpolationMode.Bilinear;
                    g.DrawImage(full, 0, 0, outW, outH);
                }
                using (MemoryStream ms = new MemoryStream()) {
                    EncoderParameters p = new EncoderParameters(1);
                    p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                    small.Save(ms, jpegCodec, p);
                    return Convert.ToBase64String(ms.ToArray());
                }
            }
        }
    }

    public static void Move(int x, int y) { SetCursorPos(x, y); }

    public static string Cursor() {
        POINT p; GetCursorPos(out p);
        return p.X + "," + p.Y;
    }

    static uint DownFlag(string b) { return b == "right" ? M_RDOWN : b == "middle" ? M_MDOWN : M_LDOWN; }
    static uint UpFlag(string b) { return b == "right" ? M_RUP : b == "middle" ? M_MUP : M_LUP; }

    public static void Button(string button, bool down) {
        Send(new INPUT[] { Mouse(down ? DownFlag(button) : UpFlag(button), 0) });
    }

    public static void Click(string button, int count) {
        for (int n = 0; n < count; n++) {
            Send(new INPUT[] { Mouse(DownFlag(button), 0), Mouse(UpFlag(button), 0) });
            Thread.Sleep(40);
        }
    }

    public static void Scroll(int clicks, bool horizontal) {
        // clicks > 0 = up / right
        Send(new INPUT[] { Mouse(horizontal ? M_HWHEEL : M_WHEEL, unchecked((uint)(clicks * 120))) });
    }

    public static void KeysDown(int[] vks) {
        foreach (int vk in vks) { Send(new INPUT[] { Key(vk, false) }); Thread.Sleep(8); }
    }

    public static void KeysUp(int[] vks) {
        for (int n = vks.Length - 1; n >= 0; n--) { Send(new INPUT[] { Key(vks[n], true) }); Thread.Sleep(8); }
    }

    public static void Combo(int[] vks, int repeat) {
        for (int r = 0; r < repeat; r++) {
            KeysDown(vks);
            KeysUp(vks);
            if (r < repeat - 1) Thread.Sleep(15);
        }
    }

    public static void TypeText(string text) {
        foreach (char c in text) {
            if (c == '\r') continue;
            if (c == '\n') Send(new INPUT[] { Key(0x0D, false), Key(0x0D, true) });
            else if (c == '\t') Send(new INPUT[] { Key(0x09, false), Key(0x09, true) });
            else Send(new INPUT[] { Uni(c, false), Uni(c, true) });
            Thread.Sleep(4);
        }
    }
}

// ---- Lower other apps' sound while the user talks (Windows Core Audio, per-app session volume) ----
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
}
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 {
    int GetAudioSessionControl(IntPtr groupingParam, int flags, out IntPtr control);
    int GetSimpleAudioVolume(IntPtr groupingParam, int flags, out IntPtr volume);
    int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
}
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator {
    int GetCount(out int count);
    int GetSession(int index, out IAudioSessionControl2 session);
}
[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
    int GetState(out int state);
    int GetDisplayName(out IntPtr name);
    int SetDisplayName(IntPtr name, IntPtr ctx);
    int GetIconPath(out IntPtr path);
    int SetIconPath(IntPtr path, IntPtr ctx);
    int GetGroupingParam(out Guid g);
    int SetGroupingParam(ref Guid g, IntPtr ctx);
    int RegisterAudioSessionNotification(IntPtr n);
    int UnregisterAudioSessionNotification(IntPtr n);
    int GetSessionIdentifier(out IntPtr id);
    int GetSessionInstanceIdentifier(out IntPtr id);
    int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
    int SetDuckingPreference(bool optOut);
}
[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume {
    int SetMasterVolume(float level, ref Guid ctx);
    int GetMasterVolume(out float level);
    int SetMute(bool mute, ref Guid ctx);
    int GetMute(out bool mute);
}
public static class Ducker {
    static readonly System.Collections.Generic.Dictionary<uint, float> saved = new System.Collections.Generic.Dictionary<uint, float>();
    static System.Collections.Generic.List<IAudioSessionControl2> Sessions() {
        var list = new System.Collections.Generic.List<IAudioSessionControl2>();
        var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
        IMMDevice dev; en.GetDefaultAudioEndpoint(0, 1, out dev);
        Guid iid = typeof(IAudioSessionManager2).GUID; object o;
        dev.Activate(ref iid, 23, IntPtr.Zero, out o);
        IAudioSessionEnumerator se; ((IAudioSessionManager2)o).GetSessionEnumerator(out se);
        int n; se.GetCount(out n);
        for (int i = 0; i < n; i++) { IAudioSessionControl2 c; se.GetSession(i, out c); list.Add(c); }
        return list;
    }
    static bool IsOurs(uint pid) {
        try { var name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); return name.Contains("electron") || name.Contains("claude agent") || name.Contains("claudeagent"); }
        catch { return true; }
    }
    // Turn every app that is playing sound down to `level` (0..1) of its own volume. Returns how many.
    public static int Duck(float level) {
        int count = 0; Guid ctx = Guid.Empty;
        foreach (var c in Sessions()) {
            try {
                int state; c.GetState(out state);
                if (state != 1 || c.IsSystemSoundsSession() == 0) continue; // only apps actively playing; never system sounds
                uint pid; c.GetProcessId(out pid);
                if (pid == 0 || IsOurs(pid) || saved.ContainsKey(pid)) continue;
                var v = (ISimpleAudioVolume)c; float cur; v.GetMasterVolume(out cur);
                saved[pid] = cur; v.SetMasterVolume(cur * level, ref ctx); count++;
            } catch { }
        }
        return count;
    }
    // Put every app back to the volume it had.
    public static int Restore() {
        int count = 0; Guid ctx = Guid.Empty;
        if (saved.Count == 0) return 0;
        foreach (var c in Sessions()) {
            try {
                uint pid; c.GetProcessId(out pid);
                float before; if (!saved.TryGetValue(pid, out before)) continue;
                ((ISimpleAudioVolume)c).SetMasterVolume(before, ref ctx); count++;
            } catch { }
        }
        saved.Clear();
        return count;
    }
}
'@

Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing

# Read the buttons, links and fields of the active window straight from Windows
# (the same information screen readers use), with their screen positions.
$script:uiConds = @{}
function Get-UiElements([string]$query, [int]$max, [bool]$withText) {
    # Loaded only when needed, so a problem here can never stop the mouse/keyboard helper.
    if (-not $script:uiLoaded) { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $script:uiLoaded = $true }
    $A = [System.Windows.Automation.AutomationElement]
    $key = if ($withText) { 'text' } else { 'controls' }
    if (-not $script:uiConds[$key]) {
        $T = [System.Windows.Automation.ControlType]
        $types = @($T::Button, $T::Hyperlink, $T::Edit, $T::MenuItem, $T::TabItem, $T::ListItem, $T::CheckBox,
                   $T::ComboBox, $T::RadioButton, $T::SplitButton, $T::TreeItem, $T::Document)
        # Waiting for "Uploading" / "Saved": also plain text, progress bars, status bars and dialogs.
        if ($withText) { $types += @($T::Text, $T::ProgressBar, $T::StatusBar, $T::Window, $T::Group) }
        $conds = $types | ForEach-Object { New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $_) }
        $script:uiConds[$key] = New-Object System.Windows.Automation.OrCondition([System.Windows.Automation.Condition[]]$conds)
    }
    $h = [WinCtl]::GetForegroundWindow()
    if ($h -eq [IntPtr]::Zero) { return @() }
    $root = $A::FromHandle($h)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $script:uiConds[$key])
    $out = New-Object System.Collections.ArrayList
    # "Save|Retry" = any of these words
    $qs = @($query.ToLowerInvariant().Split('|') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    foreach ($e in $all) {
        try {
            $c = $e.Current
            if ($c.IsOffscreen) { continue }
            $n = [string]$c.Name
            if (-not $n) { continue }
            if ($qs.Count -gt 0) {
                $ln = $n.ToLowerInvariant(); $hit = $false
                foreach ($x in $qs) { if ($ln.Contains($x)) { $hit = $true; break } }
                if (-not $hit) { continue }
            }
            $r = $c.BoundingRectangle
            if ($r.Width -le 1 -or $r.Height -le 1 -or $r.X -lt -5 -or $r.Y -lt -5) { continue }
            $t = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
            [void]$out.Add(@{ name = $n.Substring(0, [Math]::Min(80, $n.Length)); type = $t; x = [int]($r.X + $r.Width / 2); y = [int]($r.Y + $r.Height / 2) })
            if ($out.Count -ge $max) { break }
        } catch { }
    }
    return $out
}

# Text cut to at most n characters.
function Limit-Text($s, [int]$n) { $t = [string]$s; if ($t.Length -gt $n) { return $t.Substring(0, $n) }; return $t }

# The control under a screen point (for "what does this mean?" under the mouse): name, help text, type, its parent's name.
function Get-UiAt([int]$x, [int]$y) {
    if (-not $script:uiLoaded) { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $script:uiLoaded = $true }
    if (-not $script:wbLoaded) { Add-Type -AssemblyName WindowsBase; $script:wbLoaded = $true }
    $A = [System.Windows.Automation.AutomationElement]
    $pt = New-Object System.Windows.Point($x, $y)
    $e = $A::FromPoint($pt)
    if ($null -eq $e) { return @{ name = '' } }
    $c = $e.Current
    $parent = ''
    try { $p = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($e); if ($p) { $parent = Limit-Text $p.Current.Name 120 } } catch { }
    $value = ''
    if (-not $c.IsPassword) {
        try { $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $value = Limit-Text $vp.Current.Value 160 } catch { }
    }
    $bx = 0; $by = 0; $bw = 0; $bh = 0
    try { $r = $c.BoundingRectangle; $bx = [int]$r.X; $by = [int]$r.Y; $bw = [int]$r.Width; $bh = [int]$r.Height } catch { }
    $proc = ''
    try { $proc = [string](Get-Process -Id $c.ProcessId -ErrorAction SilentlyContinue).ProcessName } catch { }
    $type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    $name = Limit-Text $c.Name 200
    $help = Limit-Text $c.HelpText 300
    return @{ name = $name; type = $type; help = $help; value = $value; parent = $parent; app = $proc; x = $bx; y = $by; w = $bw; h = $bh }
}
# Browser tabs (for "switch to the Google tab"): the TabItems of each browser's tab strip, not of the web page.
function Get-TabItems($root, [int]$maxMs) {
    $W = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $T = [System.Windows.Automation.ControlType]
    $found = New-Object System.Collections.ArrayList
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue(@($root, 0))
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($queue.Count -gt 0 -and $sw.ElapsedMilliseconds -lt $maxMs) {
        $pair = $queue.Dequeue(); $el = $pair[0]; $depth = $pair[1]
        $c = $W.GetFirstChild($el)
        while ($c -ne $null) {
            $ct = $c.Current.ControlType
            if ($ct -eq $T::TabItem) { [void]$found.Add($c) }
            elseif ($ct -ne $T::Document -and $depth -lt 14) { $queue.Enqueue(@($c, $depth + 1)) } # never inside the page
            $c = $W.GetNextSibling($c)
        }
    }
    return $found
}
function Get-BrowserTabs {
    if (-not $script:uiLoaded) { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $script:uiLoaded = $true }
    $A = [System.Windows.Automation.AutomationElement]
    $out = New-Object System.Collections.ArrayList
    $procs = @(Get-Process -Name chrome, msedge, brave, vivaldi, opera, firefox, arc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
    $front = [WinCtl]::GetForegroundWindow()
    foreach ($p in $procs) {
        try {
            $i = 0
            foreach ($e in (Get-TabItems ($A::FromHandle($p.MainWindowHandle)) 1500)) {
                $i++
                $n = [string]$e.Current.Name
                $sel = $false
                try { $sel = $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch { }
                if ($n) { [void]$out.Add(@{ browser = $p.ProcessName; hwnd = [long]$p.MainWindowHandle; t = $i; title = $n; url = ''; active = ($sel -and $p.MainWindowHandle -eq $front) }) }
            }
        } catch { }
    }
    return $out
}
function Select-BrowserTab([long]$hwnd, [string]$title) {
    if (-not $script:uiLoaded) { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $script:uiLoaded = $true }
    $A = [System.Windows.Automation.AutomationElement]
    [void][WinCtl]::Bring($hwnd)
    $tab = Get-TabItems ($A::FromHandle([IntPtr]$hwnd)) 1500 | Where-Object { $_.Current.Name -eq $title } | Select-Object -First 1
    if (-not $tab) { return $false }
    try { $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); return $true } catch { }
    $r = $tab.Current.BoundingRectangle
    if ($r.Width -le 1) { return $false }
    [WinCtl]::Move([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)); [WinCtl]::Click('left', 1)
    return $true
}
$size = [WinCtl]::Init()

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$out = [Console]::Out
$in = [Console]::In

function Get-AppList {
    # Every app in the Start menu (desktop programs and Store apps).
    try {
        return Get-StartApps | ForEach-Object { @{ Name = $_.Name; AppID = $_.AppID } }
    } catch {
        $dirs = @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs")
        return Get-ChildItem -Path $dirs -Recurse -Filter *.lnk -ErrorAction SilentlyContinue |
            ForEach-Object { @{ Name = $_.BaseName; AppID = $_.FullName } }
    }
}

# Play/pause/next/previous for ONE app (e.g. Spotify), whatever window is in front.
# 1) Windows' media sessions (each player app has one), 2) WM_APPCOMMAND to the app's window.
$script:asTask = $null
function Await-WinRT($op, [Type]$type) {
    if (-not $script:asTask) {
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    }
    $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(3000)) { throw 'Windows media controls did not answer.' }
    return $task.Result
}
function Invoke-AppMedia([string]$name, [string]$action) {
    $n = $name.ToLowerInvariant()
    try {
        [void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
        $mgr = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
        $s = @($mgr.GetSessions()) | Where-Object { $_.SourceAppUserModelId.ToLowerInvariant().Contains($n) } | Select-Object -First 1
        if ($s) {
            $op = switch ($action) { 'pause' { $s.TryPauseAsync() } 'play' { $s.TryPlayAsync() } 'next' { $s.TrySkipNextAsync() } 'previous' { $s.TrySkipPreviousAsync() } default { $s.TryTogglePlayPauseAsync() } }
            if (Await-WinRT $op ([bool])) { return "media session ($($s.SourceAppUserModelId))" }
        }
    } catch { }
    $cmd = switch ($action) { 'pause' { 47 } 'play' { 46 } 'next' { 11 } 'previous' { 12 } default { 14 } }
    $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName.ToLowerInvariant().Contains($n) } | Select-Object -First 1
    if (-not $p) { throw "$name isn't open." }
    [WinCtl]::AppCommand([long]$p.MainWindowHandle, $cmd)
    return 'app command'
}

function Reply($obj) {
    $out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
    $out.Flush()
}

Reply @{ id = 0; ok = $true; data = $size }

while ($true) {
    $line = $in.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq '') { continue }
    $id = $null
    try {
        $r = ConvertFrom-Json $line
        $id = $r.id
        $data = 'OK'
        switch ($r.cmd) {
            'size'       { $data = "$([WinCtl]::Width)x$([WinCtl]::Height)" }
            'frame'      { $data = [WinCtl]::Frame([int]$r.w, [int]$r.h, [int]$r.outW, [int]$r.outH, [long]$r.q) }
            'screenshot' { $data = [WinCtl]::Screenshot([int]$r.x, [int]$r.y, [int]$r.w, [int]$r.h, [int]$r.outW, [int]$r.outH) }
            'move'       { [WinCtl]::Move([int]$r.x, [int]$r.y) }
            'cursor'     { $data = [WinCtl]::Cursor() }
            'button'     { [WinCtl]::Button([string]$r.button, [bool]$r.down) }
            'click'      { [WinCtl]::Click([string]$r.button, [int]$r.count) }
            'scroll'     { [WinCtl]::Scroll([int]$r.clicks, [bool]$r.horizontal) }
            'keysDown'   { [WinCtl]::KeysDown([int[]]@($r.vks)) }
            'keysUp'     { [WinCtl]::KeysUp([int[]]@($r.vks)) }
            'combo'      { [WinCtl]::Combo([int[]]@($r.vks), [int]$r.repeat) }
            'window'     { $n = @{ minimize = 6; maximize = 3; restore = 9 }[[string]$r.action]; if (-not $n) { throw 'unknown window action' }; $data = [WinCtl]::ShowFront([int]$n) }
            'activewindow' {
                $h = [WinCtl]::GetForegroundWindow()
                $p = Get-Process | Where-Object { $_.MainWindowHandle -eq $h } | Select-Object -First 1
                $data = if ($p) { @{ Name = $p.ProcessName; Title = $p.MainWindowTitle } } else { @{ Name = ''; Title = '' } }
            }
            'safeclose'  {
                # "close it/this window": Alt+F4, but NEVER on the desktop or taskbar (that opens Windows' Shut down box) or on Coast itself.
                $c = [WinCtl]::FrontClass()
                $h = [WinCtl]::GetForegroundWindow()
                $p = Get-Process | Where-Object { $_.MainWindowHandle -eq $h } | Select-Object -First 1
                if ($c -in @('', 'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'NotifyIconOverflowWindow')) { $data = 'desktop' }
                elseif ($p -and $p.ProcessName -in @('Coast Agent', 'Claude Agent', 'electron')) { $data = 'self' }
                else { [WinCtl]::Combo([int[]]@(0x12, 0x73), 1); $data = 'closed' }
            }
            'closetab'   {
                # Close one site's tab: find the browser window showing it (even minimized), bring it forward, Ctrl+W.
                $t = [string]$r.title
                $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$t*" -and $_.ProcessName -notin @('Coast Agent', 'Claude Agent', 'electron') } | Select-Object -First 1
                if (-not $p) { $data = '' }
                else {
                    [void][WinCtl]::Bring([long]$p.MainWindowHandle); Start-Sleep -Milliseconds 250
                    if ([WinCtl]::GetForegroundWindow() -eq $p.MainWindowHandle) { [WinCtl]::Combo([int[]]@(0x11, 0x57), 1); $data = $p.MainWindowTitle } else { $data = '' }
                }
            }
            'duck'       { $data = [Ducker]::Duck([float]$r.level) }
            'unduck'     { $data = [Ducker]::Restore() }
            'appmedia'   { $data = Invoke-AppMedia ([string]$r.name) ([string]$r.action) }
            'apps'       { $data = @(Get-AppList) }
            'launch'     {
                $id = [string]$r.appId
                if ($id -like '*.lnk') { Start-Process -FilePath $id }
                else { Start-Process -FilePath 'explorer.exe' -ArgumentList ('shell:AppsFolder\' + $id) }
            }
            'openurl'    {
                $u = [string]$r.url
                if ($u -notmatch '^https?://') { throw 'Only web addresses can be opened.' }
                Start-Process -FilePath $u
            }
            'defaultbrowser' {
                $progId = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice' -ErrorAction SilentlyContinue).ProgId
                $cmdLine = (Get-ItemProperty ("Registry::HKEY_CLASSES_ROOT\" + $progId + "\shell\open\command") -ErrorAction SilentlyContinue).'(default)'
                $exe = if ($cmdLine -match '^"([^"]+)"') { $Matches[1] } else { ($cmdLine -split ' ')[0] }
                $name = $null
                if ($exe -and (Test-Path $exe)) { $name = (Get-Item $exe).VersionInfo.ProductName; if (-not $name) { $name = [IO.Path]::GetFileNameWithoutExtension($exe) } }
                $data = @{ ProgId = $progId; Exe = $exe; Name = $name }
            }
            'launchexe'  { Start-Process -FilePath ([string]$r.path) }
            'uifind'     { $data = @(Get-UiElements ([string]$r.query) ([int]$r.max) ([bool]$r.text)) }
            'uiat'       { $data = Get-UiAt ([int]$r.x) ([int]$r.y) }
            'tabs'       { $data = @(Get-BrowserTabs) }
            'selecttab'  { $data = Select-BrowserTab ([long]$r.hwnd) ([string]$r.title) }
            'windows'    {
                $data = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.ProcessName -notin @('electron','explorer','TextInputHost','ApplicationFrameHost','SystemSettings') } |
                    ForEach-Object { @{ Name = $_.ProcessName; Title = $_.MainWindowTitle; Id = $_.Id } })
            }
            'closeapp'   {
                # Politely close every window of the matching app (like clicking its X).
                $n = [string]$r.name
                $procs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -ne 'electron' -and ($_.ProcessName -like "*$n*" -or $_.MainWindowTitle -like "*$n*") })
                foreach ($p in $procs) { [void]$p.CloseMainWindow() }
                $data = $procs.Count
            }
            'type'       { [WinCtl]::TypeText([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$r.b64))) }
            default      { throw "Unknown command: $($r.cmd)" }
        }
        Reply @{ id = $id; ok = $true; data = $data }
    } catch {
        Reply @{ id = $id; ok = $false; error = $_.Exception.Message }
    }
}
