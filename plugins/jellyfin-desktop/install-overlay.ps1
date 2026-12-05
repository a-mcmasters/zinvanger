param(
    [Parameter(Mandatory)] [string[]] $Dictionaries,
    [string] $WordField = 'Word',
    [string] $DefinitionField = 'Definition',
    [string] $Desktop = (Join-Path $env:LOCALAPPDATA 'Programs\Jellyfin Desktop')
)

$ErrorActionPreference = 'Stop'
$plugin = Join-Path $env:LOCALAPPDATA 'Zinvanger\Jellyfin Desktop'
$configPath = Join-Path $plugin 'config.json'
if (!(Test-Path -LiteralPath $configPath)) { throw 'Run install.ps1 to install desktop mining first.' }
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json -AsHashtable
$exe = Join-Path $Desktop 'Jellyfin Desktop.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Could not find Jellyfin Desktop.' }

$fields = Invoke-RestMethod 'http://127.0.0.1:8765' -Method Post -ContentType 'application/json' -TimeoutSec 5 -Body (
    @{action='modelFieldNames'; version=6; params=@{modelName=$config.model}} | ConvertTo-Json -Compress
)
if ($fields.error) { throw $fields.error }
foreach ($field in @($WordField, $DefinitionField)) {
    if ($field -and $field -notin $fields.result) { throw "Field '$field' does not exist in '$($config.model)'." }
}

$config.fields.word = $WordField
$config.fields.definition = $DefinitionField
$config.node = (Get-Command node.exe).Source
$config.desktop = (Resolve-Path -LiteralPath $exe).ProviderPath
$python = (Get-Command python.exe).Source
$zipPaths = @($Dictionaries | ForEach-Object { (Resolve-Path -LiteralPath $_).ProviderPath })
& $python (Join-Path $PSScriptRoot 'import-dictionary.py') (Join-Path $plugin 'dictionary.sqlite') @zipPaths
if ($LASTEXITCODE -ne 0) { throw 'The dictionary index could not be built.' }

foreach ($file in 'mine.mjs', 'overlay.mjs', 'overlay.ps1') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $plugin
}
$config | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $configPath -Encoding utf8NoBOM
$shell = New-Object -ComObject WScript.Shell
$pwshPath = (Get-Command pwsh.exe).Source
$overlayPath = Join-Path $plugin 'overlay.ps1'
$launch = '-NoLogo -NoProfile -STA -WindowStyle Hidden -File "' + $overlayPath + '"'
foreach ($folder in 'Programs', 'Startup') {
    $link = Join-Path ([Environment]::GetFolderPath($folder)) 'Zinvanger - Clickable Jellyfin Subtitles.lnk'
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = $pwshPath
    $shortcut.Arguments = $launch
    $shortcut.WorkingDirectory = $plugin
    $shortcut.IconLocation = "$exe,0"
    $shortcut.Save()
}
Start-Process -FilePath $pwshPath -ArgumentList $launch -WindowStyle Hidden
