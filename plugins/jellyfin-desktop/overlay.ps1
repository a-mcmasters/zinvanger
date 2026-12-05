$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JellyfinWindow {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Point point);
}
'@

$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
$created = $false
$mutex = [Threading.Mutex]::new($true, ('Local\' + ($config.pipe -split '\\')[-1] + '-overlay'), [ref]$created)
if (!$created) { $mutex.Dispose(); return }

$window = [Windows.Window]::new()
$window.Title = 'Zinvanger subtitles'
$window.WindowStyle = 'None'
$window.ResizeMode = 'NoResize'
$window.AllowsTransparency = $true
$window.Background = [Windows.Media.Brushes]::Transparent
$window.Topmost = $true
$window.ShowInTaskbar = $false
$window.ShowActivated = $false
$window.SizeToContent = 'WidthAndHeight'

$border = [Windows.Controls.Border]::new()
$border.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#ED171921')
$border.CornerRadius = [Windows.CornerRadius]::new(9)
$border.Padding = [Windows.Thickness]::new(16, 8, 16, 8)
$window.Content = $border
$menu = [Windows.Controls.ContextMenu]::new()
$exit = [Windows.Controls.MenuItem]::new()
$exit.Header = 'Exit Zinvanger subtitles'
$exit.Add_Click({ $window.Close() })
$null = $menu.Items.Add($exit)
$border.ContextMenu = $menu
$stack = [Windows.Controls.StackPanel]::new()
$border.Child = $stack

$subtitle = [Windows.Controls.TextBlock]::new()
$subtitle.Foreground = [Windows.Media.Brushes]::White
$subtitle.TextWrapping = 'Wrap'
$subtitle.TextAlignment = 'Center'
$subtitle.FontSize = 26
$null = $stack.Children.Add($subtitle)

$panel = [Windows.Controls.StackPanel]::new()
$panel.Margin = [Windows.Thickness]::new(0, 10, 0, 3)
$panel.Width = 430
$panel.Visibility = 'Collapsed'
$null = $stack.Children.Add($panel)
$heading = [Windows.Controls.TextBlock]::new()
$heading.Foreground = [Windows.Media.Brushes]::White
$heading.FontSize = 20
$heading.FontWeight = 'SemiBold'
$null = $panel.Children.Add($heading)
$status = [Windows.Controls.TextBlock]::new()
$status.Foreground = [Windows.Media.Brushes]::White
$status.TextWrapping = 'Wrap'
$status.Margin = [Windows.Thickness]::new(0, 5, 0, 5)
$null = $panel.Children.Add($status)
$definitions = [Windows.Controls.ListBox]::new()
$definitions.MaxHeight = 210
$definitions.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#242632')
$null = $panel.Children.Add($definitions)
[Windows.Controls.ScrollViewer]::SetHorizontalScrollBarVisibility($definitions, 'Disabled')

$buttons = [Windows.Controls.StackPanel]::new()
$buttons.Orientation = 'Horizontal'
$buttons.HorizontalAlignment = 'Right'
$buttons.Margin = [Windows.Thickness]::new(0, 8, 0, 0)
$null = $panel.Children.Add($buttons)
$close = [Windows.Controls.Button]::new()
$close.Content = 'Close'
$close.Padding = [Windows.Thickness]::new(12, 4, 12, 4)
$null = $buttons.Children.Add($close)
$mine = [Windows.Controls.Button]::new()
$mine.Content = 'Open Anki draft'
$mine.Margin = [Windows.Thickness]::new(8, 0, 0, 0)
$mine.Padding = $close.Padding
$null = $buttons.Children.Add($mine)

$script:bridge = $null
$script:nextStart = [DateTime]::MinValue
$script:activeCue = $null
$script:pollPending = $false
$script:playerWindow = [IntPtr]::Zero

function Send-Request($Request) {
    if ($script:bridge -and !$script:bridge.HasExited) {
        try {
            $script:bridge.StandardInput.WriteLine(($Request | ConvertTo-Json -Compress))
            $script:bridge.StandardInput.Flush()
        } catch [IO.IOException] {}
    }
}

function Show-Cue($Message) {
    if ($script:activeCue.cue -ceq $Message.cue -and $script:activeCue.start -eq $Message.start -and
        $script:activeCue.end -eq $Message.end) { return }
    $script:activeCue = $Message
    $panel.Visibility = 'Collapsed'
    $subtitle.Inlines.Clear()
    foreach ($segment in $Message.segments) {
        $run = [Windows.Documents.Run]::new([string]$segment.text)
        if ($null -eq $segment.start) {
            $subtitle.Inlines.Add($run)
            continue
        }
        $link = [Windows.Documents.Hyperlink]::new($run)
        $link.Tag = $segment.start
        $link.Foreground = [Windows.Media.Brushes]::White
        $link.TextDecorations = $null
        $link.Add_MouseEnter({ param($sender, $eventArgs) $sender.TextDecorations = [Windows.TextDecorations]::Underline })
        $link.Add_MouseLeave({ param($sender, $eventArgs) $sender.TextDecorations = $null })
        $link.Add_Click({
            param($sender, $eventArgs)
            $heading.Text = $sender.Inlines.FirstInline.Text
            $status.Text = 'Looking up…'
            $definitions.Visibility = 'Collapsed'
            $mine.IsEnabled = $false
            $panel.Visibility = 'Visible'
            Send-Request @{type='lookup'; cue=$script:activeCue.cue; start=$script:activeCue.start;
                end=$script:activeCue.end; offset=$sender.Tag}
        })
        $subtitle.Inlines.Add($link)
    }
}

function Show-Definition($Message) {
    $heading.Text = $Message.word
    $definitions.Items.Clear()
    foreach ($meaning in $Message.meanings) {
        $item = [Windows.Controls.ListBoxItem]::new()
        $text = [Windows.Controls.TextBlock]::new()
        $text.Foreground = [Windows.Media.Brushes]::White
        $text.TextWrapping = 'Wrap'
        $text.MaxWidth = 390
        $text.Padding = [Windows.Thickness]::new(5)
        $text.Text = "$($meaning.term) · $($meaning.dictionary)`n$($meaning.definition)"
        $item.Content = $text
        $null = $definitions.Items.Add($item)
    }
    $definitions.Visibility = if ($definitions.Items.Count) { 'Visible' } else { 'Collapsed' }
    $definitions.SelectedIndex = 0
    $status.Text = if ($definitions.Items.Count) { '' } else { 'No dictionary match. You can still mine this word.' }
    $mine.IsEnabled = $true
    $panel.Visibility = 'Visible'
}

$close.Add_Click({ $panel.Visibility = 'Collapsed' })
$window.Add_KeyDown({ if ($_.Key -eq 'Escape') { $panel.Visibility = 'Collapsed' } })
$mine.Add_Click({
    $mine.IsEnabled = $false
    $status.Text = 'Preparing Anki draft…'
    Send-Request @{type='mine'; index=$definitions.SelectedIndex}
})

function Start-Bridge {
    $script:nextStart = [DateTime]::UtcNow.AddSeconds(3)
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $config.node
    $info.Arguments = '--no-warnings "' + (Join-Path $PSScriptRoot 'overlay.mjs') + '"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    $script:bridge = [Diagnostics.Process]::Start($info)
    $script:read = $script:bridge.StandardOutput.ReadLineAsync()
    $script:errors = $script:bridge.StandardError.ReadToEndAsync()
    $script:pollPending = $false
}

function Update-Position($Handle) {
    $rect = [JellyfinWindow+Rect]::new()
    $point = [JellyfinWindow+Point]::new()
    if (![JellyfinWindow]::GetClientRect($Handle, [ref]$rect) -or
        ![JellyfinWindow]::ClientToScreen($Handle, [ref]$point)) { return }
    $source = [Windows.PresentationSource]::FromVisual($window)
    if (!$source -or $rect.Right -lt 200 -or $rect.Bottom -lt 150) { return }
    $transform = $source.CompositionTarget.TransformFromDevice
    $origin = $transform.Transform([Windows.Point]::new($point.X, $point.Y))
    $size = $transform.Transform([Windows.Point]::new($rect.Right, $rect.Bottom))
    $subtitle.MaxWidth = [Math]::Max(120, $size.X * .80 - 32)
    $panel.Width = [Math]::Min(430, $subtitle.MaxWidth)
    $window.UpdateLayout()
    $window.Left = $origin.X + ($size.X - $window.ActualWidth) / 2
    $window.Top = $origin.Y + [Math]::Max(0, $size.Y * .91 - $window.ActualHeight)
}

$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(100)
$timer.Add_Tick({
    $foreground = [JellyfinWindow]::GetForegroundWindow()
    [uint32]$foregroundId = 0
    $null = [JellyfinWindow]::GetWindowThreadProcessId($foreground, [ref]$foregroundId)
    $app = Get-Process -Id $foregroundId -ErrorAction SilentlyContinue
    $playerActive = $app -and $app.ProcessName -eq 'Jellyfin Desktop' -and $app.Path -eq $config.desktop
    if ($playerActive) { $script:playerWindow = $foreground }
    $active = $playerActive -or ($foregroundId -eq $PID -and $window.IsVisible)

    if ($script:bridge -and $script:bridge.HasExited) {
        $script:bridge.Dispose()
        $script:bridge = $null
        $script:activeCue = $null
        $panel.Visibility = 'Collapsed'
    }
    if (!$script:bridge -and $active -and [DateTime]::UtcNow -ge $script:nextStart) { Start-Bridge }
    if ($script:bridge) {
        while ($script:read.IsCompleted -and !$script:read.IsFaulted -and $script:read.Result) {
            $message = $script:read.Result | ConvertFrom-Json
            $script:read = $script:bridge.StandardOutput.ReadLineAsync()
            switch ($message.type) {
                'cue' { $script:pollPending = $false; Show-Cue $message }
                'definition' { Show-Definition $message }
                'mined' { $panel.Visibility = 'Collapsed' }
                'error' {
                    $script:pollPending = $false
                    if ($panel.Visibility -eq 'Visible') {
                        $status.Text = $message.text
                        if ($message.action -eq 'mine') { $mine.IsEnabled = $true }
                    }
                }
            }
        }
        if (!$script:pollPending) {
            Send-Request @{type='poll'; active=[bool]$active}
            $script:pollPending = $true
        }
    }
    if ($active -and $script:activeCue.cue) {
        if (!$window.IsVisible) {
            $window.Left = -10000
            $window.Top = -10000
            $window.Show()
        }
        Update-Position $script:playerWindow
    } elseif ($window.IsVisible) {
        $window.Hide()
    }
})

$window.Add_Closed({ [Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown() })
try {
    $timer.Start()
    [Windows.Threading.Dispatcher]::Run()
} finally {
    $timer.Stop()
    if ($script:bridge) {
        $script:bridge.StandardInput.Close()
        $null = $script:bridge.WaitForExit(4500)
        $script:bridge.Dispose()
    }
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
