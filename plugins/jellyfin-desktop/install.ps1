param(
    [Parameter(Mandatory)] [string] $Deck,
    [Parameter(Mandatory)] [string] $Model,
    [Parameter(Mandatory)] [string] $Library,
    [string] $Server = 'http://localhost:8096',
    [string] $SentenceField = 'Sentence',
    [string] $AudioField = 'Audio',
    [string] $ImageField = 'Image',
    [string] $SourceField = 'Source',
    [string] $Desktop = (Join-Path $env:LOCALAPPDATA 'Programs\Jellyfin Desktop')
)

$ErrorActionPreference = 'Stop'
$nodePath = (Get-Command node.exe).Source
$ffmpegPath = (Get-Command ffmpeg.exe).Source
$libraryPath = (Resolve-Path -LiteralPath $Library).ProviderPath
$serverUri = [Uri]$Server
if (!$serverUri.IsLoopback -or $serverUri.Scheme -notin 'http', 'https' -or $serverUri.UserInfo) {
    throw 'The mining plugin requires a local Jellyfin server address.'
}

$profile = (Get-Content -LiteralPath (Join-Path $Desktop 'data\profiles.json') -Raw | ConvertFrom-Json).defaultProfile
if ($profile -notmatch '^[a-f0-9]{32}$') { throw 'Could not identify the portable Jellyfin Desktop profile.' }
$exe = Join-Path $Desktop 'Jellyfin Desktop.exe'
$settingsPath = Join-Path $Desktop "data\profiles\$profile\jellyfin-desktop.conf"
$shortcutPath = Join-Path ([Environment]::GetFolderPath('Programs')) 'Zinvanger - Mine Jellyfin Subtitle.lnk'
$plugin = Join-Path $env:LOCALAPPDATA 'Zinvanger\Jellyfin Desktop'
$configPath = Join-Path $plugin 'config.json'

function Invoke-Anki([string] $Action, [hashtable] $Parameters = @{}) {
    $result = Invoke-RestMethod 'http://127.0.0.1:8765' -Method Post -ContentType 'application/json' -TimeoutSec 5 -Body (
        @{action=$Action; version=6; params=$Parameters} | ConvertTo-Json -Compress
    )
    if ($result.error) { throw $result.error }
    return $result.result
}

if ($Deck -notin (Invoke-Anki 'deckNames')) { throw "Anki deck '$Deck' does not exist." }
$fields = Invoke-Anki 'modelFieldNames' @{modelName=$Model}
foreach ($field in @($SentenceField, $AudioField, $ImageField, $SourceField)) {
    if ($field -and $field -notin $fields) { throw "Field '$field' does not exist in '$Model'." }
}

$app = Get-Process 'Jellyfin Desktop' -ErrorAction SilentlyContinue | Where-Object Path -EQ $exe
if ($app) {
    if (!$app.CloseMainWindow() -or !$app.WaitForExit(6000)) { throw 'Jellyfin Desktop did not close gracefully.' }
}

try {
    $settings = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json -AsHashtable
    $lines = @($settings.sections.other.other_conf -split '\r?\n' | Where-Object { $_ })
    $pipeOption = $lines | Where-Object { $_ -match '^\s*input-ipc-server\s*=' }
    $existing = if (Test-Path -LiteralPath $configPath) {
        Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json -AsHashtable
    }
    if ($pipeOption -and (!$existing -or $pipeOption -cne "input-ipc-server=$($existing.pipe)")) {
        throw 'This Jellyfin Desktop profile already has an mpv IPC configuration.'
    }
    $pipe = if ($existing) { $existing.pipe } else { '\\.\pipe\zinvanger-jellyfin-' + [guid]::NewGuid().ToString('N') }

    New-Item -ItemType Directory -Force -Path $plugin | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'mine.mjs') -Destination $plugin
    $config = if ($existing) { $existing } else { @{fields=@{}} }
    $config.pipe = $pipe
    $config.server = $Server
    $config.library = $libraryPath
    $config.ffmpeg = $ffmpegPath
    $config.deck = $Deck
    $config.model = $Model
    $config.fields.sentence = $SentenceField
    $config.fields.audio = $AudioField
    $config.fields.image = $ImageField
    $config.fields.source = $SourceField
    $config | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $configPath -Encoding utf8NoBOM

    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
    $shortcut.TargetPath = (Get-Command powershell.exe).Source
    $shortcut.Arguments = '-NoLogo -NoProfile -WindowStyle Hidden -Command "& ''{0}'' ''{1}''"' -f (
        $nodePath.Replace("'", "''")
    ), (Join-Path $plugin 'mine.mjs').Replace("'", "''")
    $shortcut.WorkingDirectory = $plugin
    $shortcut.IconLocation = "$exe,0"
    $shortcut.Hotkey = 'CTRL+ALT+M'
    $shortcut.Save()

    if (!$pipeOption) {
        $backup = "$settingsPath.pre-zinvanger"
        if (!(Test-Path -LiteralPath $backup)) { Copy-Item -LiteralPath $settingsPath -Destination $backup }
        $settings.sections.other.other_conf = ($lines + "input-ipc-server=$pipe") -join "`n"
        $settings | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath $settingsPath -Encoding utf8NoBOM
    }
} finally {
    Start-Process -FilePath $exe -WorkingDirectory $Desktop
}
