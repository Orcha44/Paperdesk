@echo off
setlocal DisableDelayedExpansion
rem Public source repository used for installation and updates.
set "PAPERDESK_REPOSITORY=https://github.com/Orcha44/Paperdesk"
set "PAPERDESK_INSTALLER=%~f0"
set "PAPERDESK_DIRECTORY=%~dp0"
set "PAPERDESK_MODE=%~1"
rem Keep this block together: setup can replace this file while it is running.
(
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$source = Get-Content -LiteralPath $env:PAPERDESK_INSTALLER -Raw; $payload = ($source -split '# BEGIN POWERSHELL\r?\n', 2)[1]; & ([scriptblock]::Create($payload)) -Directory $env:PAPERDESK_DIRECTORY -Repository $env:PAPERDESK_REPOSITORY -Update:($env:PAPERDESK_MODE -eq '--update')"
  if errorlevel 1 (
    echo.
    echo Paperdesk setup did not finish. See the message above.
    pause
    exit /b 1
  )
  echo.
  pause
  exit /b 0
)
# BEGIN POWERSHELL
[CmdletBinding()]
param(
    [string] $Directory,
    [string] $Repository,
    [switch] $Update
)

function ConvertTo-PaperdeskRepository([string] $Value) {
    $value = $Value.Trim() -replace '^https://github\.com/', '' -replace '/$', '' -replace '\.git$', ''
    if ($value -notmatch '^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$' -or ($value.Split('/')[1] -in '.', '..')) {
        throw 'Enter a public GitHub repository as https://github.com/OWNER/REPO or OWNER/REPO.'
    }
    return "https://github.com/$value"
}

function Receive-PaperdeskFile([string] $Uri, [string] $Destination) {
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Invoke-WebRequest -Uri $Uri -OutFile $Destination -UseBasicParsing -TimeoutSec 180 -UserAgent 'Paperdesk-Installer' -ErrorAction Stop
            return
        } catch {
            if ($attempt -eq 3) { throw "Could not download $Uri. Check your internet connection and that the repository is public with a main branch. $($_.Exception.Message)" }
            Start-Sleep -Seconds $attempt
        }
    }
}

function Expand-PaperdeskArchive([string] $Archive, [string] $Destination) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $prefix = [IO.Path]::GetFullPath($Destination).TrimEnd('\') + '\'
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName.Contains(':') -or [IO.Path]::IsPathRooted($entry.FullName)) { throw 'The download contains an unsafe archive path.' }
            $target = [IO.Path]::GetFullPath((Join-Path $Destination $entry.FullName))
            if (-not $target.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'The download contains an unsafe archive path.' }
        }
    } finally { $zip.Dispose() }
    [IO.Compression.ZipFile]::ExtractToDirectory($Archive, $Destination)
}

function Assert-PaperdeskEntry([string] $Name) {
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $Name.TrimEnd('.', ' ') -ne $Name -or $Name -in '.', '..', '.git', '.runtime', '.npm-cache' -or
        $Name.StartsWith('.paperdesk-', [StringComparison]::OrdinalIgnoreCase) -or $Name.StartsWith('.local-server', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Invalid managed application entry: $Name"
    }
}

function Remove-PaperdeskEntry([string] $Root, [string] $Name) {
    # All recursive removals are limited to one verified child of the given root.
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name -match '[/\\:]' -or $Name -in '.', '..') { throw 'Refusing to remove an invalid path.' }
    $parent = [IO.Path]::GetFullPath($Root).TrimEnd('\')
    $target = [IO.Path]::GetFullPath((Join-Path $parent $Name))
    if ([IO.Path]::GetDirectoryName($target) -ne $parent) { throw 'Refusing to remove a path outside setup.' }
    if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop }
}

function Find-PaperdeskNode([string] $Root) {
    $candidates = @((Join-Path $Root '.runtime\node\node.exe'))
    $systemNode = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($systemNode) { $candidates += $systemNode.Source }
    foreach ($candidate in $candidates) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        $npm = Join-Path (Split-Path -Parent $candidate) 'node_modules\npm\bin\npm-cli.js'
        $version = & $candidate --version 2>$null
        if ($LASTEXITCODE -eq 0 -and $version -match '^v(\d+)\.' -and [int] $Matches[1] -ge 24 -and (Test-Path -LiteralPath $npm -PathType Leaf)) {
            return @{ Node = $candidate; Npm = $npm }
        }
    }
    return $null
}

function Get-PaperdeskRuntime([string] $Root, [string] $Stage) {
    $installed = Find-PaperdeskNode $Root
    if ($installed) { return $installed }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'Paperdesk requires 64-bit Windows.' }
    $architecture = 'x64'
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { $architecture = 'arm64' }
    Write-Host 'Downloading a private Node.js 24 runtime (no admin installation needed)...'
    $base = 'https://nodejs.org/dist/latest-v24.x'
    $checksums = Join-Path $Stage 'SHASUMS256.txt'
    Receive-PaperdeskFile "$base/SHASUMS256.txt" $checksums
    $record = Get-Content -LiteralPath $checksums | Where-Object { $_ -match "^[a-fA-F0-9]{64}\s+node-v24\.\d+\.\d+-win-$architecture\.zip$" } | Select-Object -First 1
    if (-not $record) { throw 'The Node.js download did not include a supported Windows runtime.' }
    $expectedHash, $filename = $record -split '\s+', 2
    $archive = Join-Path $Stage 'node.zip'
    Receive-PaperdeskFile "$base/$filename" $archive
    $algorithm = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($archive)
    try { $actualHash = [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $algorithm.Dispose() }
    if ($actualHash -ne $expectedHash) { throw 'The Node.js download failed its SHA-256 check. Try setup again.' }
    $expanded = Join-Path $Stage 'node-download'
    Expand-PaperdeskArchive $archive $expanded
    $runtime = Join-Path $Stage '.runtime'
    New-Item -ItemType Directory -Path $runtime -ErrorAction Stop | Out-Null
    Move-Item -LiteralPath (Join-Path $expanded ($filename -replace '\.zip$', '')) -Destination (Join-Path $runtime 'node') -ErrorAction Stop
    $node = Find-PaperdeskNode $Stage
    if (-not $node) { throw 'The downloaded Node.js runtime could not start.' }
    return $node
}

function Stop-PaperdeskIdleServer([string] $Root) {
    $record = Join-Path $Root '.local-server.json'
    if (-not (Test-Path -LiteralPath $record)) { return }
    $saved = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json
    try { $health = Invoke-RestMethod 'http://127.0.0.1:5173/_paperdesk/health' -TimeoutSec 2 -ErrorAction Stop }
    catch {
        if ($_.Exception.InnerException -is [Net.Sockets.SocketException] -or
            ($_.Exception -is [Net.WebException] -and $_.Exception.Status -eq [Net.WebExceptionStatus]::ConnectFailure)) { return }
        throw 'Could not check whether Paperdesk is closed. Close its windows and try again.'
    }
    if ($health.app -ne 'paperdesk' -or $health.workspace -ne $saved.workspace -or $health.pid -ne $saved.pid) { return }
    if (-not $health.lifecycle -or $health.lifecycle.windows -gt 0) { throw 'Close all Paperdesk windows before installing or updating, then try again.' }
    Invoke-RestMethod 'http://127.0.0.1:5173/_paperdesk/stop' -Method Post -Headers @{ Authorization = "Bearer $($health.lifecycle.token)" } -TimeoutSec 3 -ErrorAction Stop | Out-Null
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        if (-not (Test-Path -LiteralPath $record)) { return }
        Start-Sleep -Milliseconds 100
    }
    throw 'The previous Paperdesk server has not finished stopping. Try again.'
}

function Invoke-PaperdeskBuild([hashtable] $Runtime, [string] $Source, [string] $Root) {
    $previousPath = $env:PATH
    Push-Location -LiteralPath $Source
    try {
        $env:PATH = (Split-Path -Parent $Runtime.Node) + ';' + $env:PATH
        Write-Host 'Installing application dependencies...'
        & $Runtime.Node $Runtime.Npm ci --include=dev --cache (Join-Path $Root '.npm-cache') --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. The previous installation has not been replaced.' }
        Write-Host 'Building Paperdesk...'
        & $Runtime.Node $Runtime.Npm run build
        if ($LASTEXITCODE -ne 0) { throw 'The application build failed. The previous installation has not been replaced.' }
        if (-not (Test-Path -LiteralPath (Join-Path $Source 'dist\index.html') -PathType Leaf)) { throw 'The application build did not create dist/index.html.' }
    } finally {
        $env:PATH = $previousPath
        Pop-Location
    }
}

function New-PaperdeskShortcut([string] $Root, [string] $DesktopDirectory = [Environment]::GetFolderPath('DesktopDirectory')) {
    if (-not $DesktopDirectory -or -not (Test-Path -LiteralPath $DesktopDirectory -PathType Container)) { throw 'Could not find your Desktop folder to create the shortcut.' }
    # Use the Unicode Shell interface: WScript.Shell can corrupt Hebrew paths.
    if (-not ('Paperdesk.Shortcut' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
namespace Paperdesk {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    internal class ShellLink { }
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr data, uint flags);
        void GetIDList(out IntPtr list);
        void SetIDList(IntPtr list);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetHotkey(out short value);
        void SetHotkey(short value);
        void GetShowCmd(out int value);
        void SetShowCmd(int value);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string value, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string value, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string value);
    }
    public static class Shortcut {
        public static void Create(string file, string target, string directory, string icon) {
            var link = (IShellLinkW)new ShellLink();
            try {
                link.SetPath(target);
                link.SetWorkingDirectory(directory);
                link.SetDescription("Open Paperdesk PDF editor");
                link.SetIconLocation(icon, 0);
                link.SetShowCmd(7);
                ((IPersistFile)link).Save(file, true);
            } finally { Marshal.ReleaseComObject(link); }
        }
        public static string[] Read(string file) {
            var link = (IShellLinkW)new ShellLink();
            try {
                ((IPersistFile)link).Load(file, 0);
                var target = new StringBuilder(32768);
                var directory = new StringBuilder(32768);
                var icon = new StringBuilder(32768);
                int index;
                link.GetPath(target, target.Capacity, IntPtr.Zero, 0);
                link.GetWorkingDirectory(directory, directory.Capacity);
                link.GetIconLocation(icon, icon.Capacity, out index);
                return new[] { target.ToString(), directory.ToString(), icon.ToString() };
            } finally { Marshal.ReleaseComObject(link); }
        }
    }
}
'@
    }
    [Paperdesk.Shortcut]::Create((Join-Path $DesktopDirectory 'Paperdesk.lnk'), (Join-Path $Root 'Start Paperdesk.cmd'), $Root, (Join-Path $Root 'public\paperdesk.ico'))
}

function Install-PaperdeskEntries([string] $Root, [string] $Source, [string] $Stage, [string[]] $Previous, [string[]] $Current) {
    $backup = Join-Path $Stage 'backup'
    New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
    $moved = New-Object 'Collections.Generic.List[string]'
    $written = New-Object 'Collections.Generic.List[string]'
    $names = @(@($Previous) + @($Current) | Select-Object -Unique)
    try {
        foreach ($name in $names) {
            $target = Join-Path $Root $name
            if (Test-Path -LiteralPath $target) {
                Move-Item -LiteralPath $target -Destination (Join-Path $backup $name) -ErrorAction Stop
                $moved.Add($name)
            }
        }
        foreach ($name in $Current) {
            Move-Item -LiteralPath (Join-Path $Source $name) -Destination (Join-Path $Root $name) -ErrorAction Stop
            $written.Add($name)
        }
    } catch {
        $failure = $_
        try {
            foreach ($name in $written) { Remove-PaperdeskEntry $Root $name }
            foreach ($name in $moved) { Move-Item -LiteralPath (Join-Path $backup $name) -Destination (Join-Path $Root $name) -ErrorAction Stop }
        } catch {
            # Keep the backup if Windows prevents recovery (for example, a locked file).
            $script:PaperdeskKeepStage = $true
            throw "Setup could not finish restoring the previous version. Its backup is at $backup. $($_.Exception.Message)"
        }
        throw "Could not replace the application files; the previous version was restored. $($failure.Exception.Message)"
    }
}

function Invoke-PaperdeskInstall(
    [string] $Directory,
    [string] $Repository,
    [switch] $Update,
    [string] $DesktopDirectory = [Environment]::GetFolderPath('DesktopDirectory')
) {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $root = [IO.Path]::GetFullPath($Directory).TrimEnd('\')
    if ($root.Length -le 3) { throw 'Put the installer in an application folder, rather than directly in the root of a drive.' }
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw 'Place the installer in the folder where you want Paperdesk installed.' }
    if (Test-Path -LiteralPath (Join-Path $root '.git')) { throw 'This folder is a developer Git checkout. Put the installer in a separate folder, or use git pull --ff-only for this checkout.' }
    $lock = $null
    $stage = $null
    $script:PaperdeskKeepStage = $false
    try {
        try { $lock = [IO.File]::Open((Join-Path $root '.paperdesk-install.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
        catch { throw 'Another Paperdesk setup is running, or this folder is not writable. Close the other setup or choose a writable folder.' }
        $statePath = Join-Path $root '.paperdesk-install.json'
        $previous = @()
        if (Test-Path -LiteralPath $statePath) {
            $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
            if ($state.schemaVersion -ne 1 -or $state.branch -ne 'main' -or -not $state.managedEntries) { throw 'The saved installation information is invalid.' }
            $Repository = ConvertTo-PaperdeskRepository $state.repository
            $previous = @($state.managedEntries)
            foreach ($name in $previous) { Assert-PaperdeskEntry $name }
        } elseif ($Update) {
            throw 'Paperdesk has not been installed in this folder yet. Run Install Paperdesk.cmd first.'
        } else {
            if (-not $Repository) { $Repository = Read-Host 'Public GitHub repository (https://github.com/OWNER/REPO)' }
            $Repository = ConvertTo-PaperdeskRepository $Repository
        }
        Stop-PaperdeskIdleServer $root
        Write-Host "Installing latest main from $Repository"
        Write-Host "Destination: $root"
        $stage = Join-Path $root ('.paperdesk-setup-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $stage -ErrorAction Stop | Out-Null
        $archive = Join-Path $stage 'main.zip'
        Write-Host 'Downloading main...'
        Receive-PaperdeskFile "$Repository/archive/refs/heads/main.zip" $archive
        $expanded = Join-Path $stage 'download'
        Expand-PaperdeskArchive $archive $expanded
        $roots = @(Get-ChildItem -LiteralPath $expanded -Force)
        if ($roots.Count -ne 1 -or -not $roots[0].PSIsContainer) { throw 'The download is not a GitHub source archive.' }
        $source = $roots[0].FullName
        foreach ($file in @('package.json', 'package-lock.json', 'Install Paperdesk.cmd', 'Start Paperdesk.cmd', 'Stop Paperdesk.cmd', 'Update Paperdesk.cmd', 'scripts\server.mjs', 'public\paperdesk.ico')) {
            if (-not (Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) { throw "The repository is missing $file. Publish the complete Paperdesk project on main." }
        }
        $package = Get-Content -LiteralPath (Join-Path $source 'package.json') -Raw | ConvertFrom-Json
        if ($package.name -ne 'paperdesk' -or -not $package.scripts.build) { throw 'This repository is not a Paperdesk application.' }
        $entries = @(Get-ChildItem -LiteralPath $source -Force | ForEach-Object { $_.Name })
        foreach ($name in $entries) {
            Assert-PaperdeskEntry $name
            if ($name -in 'node_modules', 'dist') { throw "The source archive must not contain $name. Publish source files only." }
        }
        $managed = @(@($entries) + @('node_modules', 'dist') | Select-Object -Unique)
        foreach ($name in $managed) {
            if ((Test-Path -LiteralPath (Join-Path $root $name)) -and $name -notin $previous -and $name -notin 'Install Paperdesk.cmd', 'Update Paperdesk.cmd') {
                throw "The folder already contains $name, which is not managed by this installer. Put the installer in a separate folder to keep those files."
            }
        }
        $runtime = Get-PaperdeskRuntime $root $stage
        Invoke-PaperdeskBuild $runtime $source $root
        $current = @($managed) + @('.paperdesk-install.json')
        if (Test-Path -LiteralPath (Join-Path $stage '.runtime')) {
            Move-Item -LiteralPath (Join-Path $stage '.runtime') -Destination (Join-Path $source '.runtime') -ErrorAction Stop
            $current += '.runtime'
        }
        @{
            schemaVersion = 1
            repository = $Repository
            branch = 'main'
            updatedAtUtc = [DateTime]::UtcNow.ToString('o')
            managedEntries = $managed
        } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $source '.paperdesk-install.json') -Encoding UTF8
        Stop-PaperdeskIdleServer $root
        Install-PaperdeskEntries $root $source $stage (@($previous) + @('.paperdesk-install.json')) $current
        New-PaperdeskShortcut $root $DesktopDirectory
        Write-Host ''
        Write-Host 'Paperdesk is ready. Open the Paperdesk desktop shortcut to start.' -ForegroundColor Green
        Write-Host 'To update later, close Paperdesk and double-click Update Paperdesk.cmd.'
    } finally {
        try {
            if ($stage -and -not $script:PaperdeskKeepStage) { Remove-PaperdeskEntry $root (Split-Path -Leaf $stage) }
        } finally { if ($lock) { $lock.Dispose() } }
    }
}

# Dot-sourcing the payload exposes the functions for the offline installer tests.
if ($MyInvocation.InvocationName -ne '.') {
    try { Invoke-PaperdeskInstall -Directory $Directory -Repository $Repository -Update:$Update }
    catch { Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
}
