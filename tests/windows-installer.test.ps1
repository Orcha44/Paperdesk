$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$project = Split-Path -Parent $PSScriptRoot
$installerText = Get-Content -LiteralPath (Join-Path $project 'Install Paperdesk.cmd') -Raw
$payload = ($installerText -split '# BEGIN POWERSHELL\r?\n', 2)[1]
. ([scriptblock]::Create($payload))
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression

$testName = 'installer-tests-' + [Guid]::NewGuid().ToString('N')
$testRoot = Join-Path (Join-Path $project 'tmp') $testName
New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
$desktop = Join-Path $testRoot 'Desktop'
New-Item -ItemType Directory -Path $desktop | Out-Null
$script:checks = 0
$script:archive = $null
$script:downloads = 0
$previousOffline = $env:npm_config_offline
$previousLogLevel = $env:npm_config_loglevel
$env:npm_config_offline = 'true'
$env:npm_config_loglevel = 'error'

function Assert-True($Condition, [string] $Message) {
    if (-not $Condition) { throw "FAIL: $Message" }
    $script:checks++
}

function Assert-Equal($Actual, $Expected, [string] $Message) {
    Assert-True ($Actual -ceq $Expected) "$Message (expected '$Expected', got '$Actual')"
}

function Assert-Fails([scriptblock] $Action, [string] $MessagePattern) {
    $failure = $null
    try { & $Action } catch { $failure = $_.Exception.Message }
    Assert-True ($null -ne $failure -and $failure -match $MessagePattern) "Expected failure matching '$MessagePattern'; got '$failure'"
}

function Read-TestFile([string] $Path) {
    return [IO.File]::ReadAllText($Path)
}

function Receive-PaperdeskFile([string] $Uri, [string] $Destination) {
    $script:downloads++
    Assert-Equal $Uri 'https://github.com/example/paperdesk/archive/refs/heads/main.zip' 'Uses the main branch archive'
    if (-not $script:archive) { throw 'Simulated download failure' }
    Copy-Item -LiteralPath $script:archive -Destination $Destination
}

function New-TestArchive([string] $Version, [switch] $BrokenBuild, [switch] $ObsoleteFile) {
    $container = Join-Path $testRoot ('fixture-' + $Version)
    $source = Join-Path $container 'paperdesk-main'
    New-Item -ItemType Directory -Path $source, (Join-Path $source 'scripts'), (Join-Path $source 'src'), (Join-Path $source 'public') -Force | Out-Null
    foreach ($file in 'Install Paperdesk.cmd', 'Start Paperdesk.cmd', 'Stop Paperdesk.cmd', 'Update Paperdesk.cmd', 'public\paperdesk.ico') {
        Copy-Item -LiteralPath (Join-Path $project $file) -Destination (Join-Path $source $file)
    }
    [IO.File]::WriteAllText((Join-Path $source 'scripts\server.mjs'), '// Fixture server')
    [IO.File]::WriteAllText((Join-Path $source 'scripts\start-local.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync(new URL('../started-with.txt', import.meta.url), process.execPath);")
    [IO.File]::WriteAllText((Join-Path $source 'scripts\stop-local.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync(new URL('../stopped-with.txt', import.meta.url), process.execPath);")
    $package = @{ name = 'paperdesk'; version = $Version; type = 'module'; scripts = @{ build = 'node scripts/build.mjs' } }
    $package | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $source 'package.json') -Encoding UTF8
    @{
        name = 'paperdesk'; version = $Version; lockfileVersion = 3; requires = $true
        packages = @{ '' = @{ name = 'paperdesk'; version = $Version } }
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $source 'package-lock.json') -Encoding UTF8
    $build = "import { mkdirSync, writeFileSync } from 'node:fs'; mkdirSync('dist', { recursive: true }); mkdirSync('node_modules', { recursive: true }); writeFileSync('dist/index.html', '$Version');"
    if ($BrokenBuild) { $build = 'process.exit(9);' }
    [IO.File]::WriteAllText((Join-Path $source 'scripts\build.mjs'), $build)
    [IO.File]::WriteAllText((Join-Path $source 'src\version.txt'), $Version)
    if ($ObsoleteFile) {
        [IO.File]::WriteAllText((Join-Path $source 'obsolete.txt'), 'old file')
        [IO.File]::WriteAllText((Join-Path $source 'src\obsolete.txt'), 'old nested file')
    }
    $archive = Join-Path $testRoot ("main-$Version.zip")
    [IO.Compression.ZipFile]::CreateFromDirectory($source, $archive, [IO.Compression.CompressionLevel]::Fastest, $true)
    return $archive
}

function Invoke-TestCommandFile([string] $File) {
    $process = New-Object Diagnostics.Process
    $process.StartInfo.FileName = $env:ComSpec
    $process.StartInfo.Arguments = '/d /s /c ""' + $File + '""'
    $process.StartInfo.UseShellExecute = $false
    $process.StartInfo.CreateNoWindow = $true
    $process.StartInfo.RedirectStandardInput = $true
    $process.StartInfo.RedirectStandardOutput = $true
    $process.StartInfo.RedirectStandardError = $true
    try {
        $process.Start() | Out-Null
        $process.StandardInput.WriteLine(' ')
        $process.StandardInput.Close()
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(45000)) { $process.Kill(); throw 'The standalone installer command timed out.' }
        if ($process.ExitCode -ne 0) { throw "Standalone command failed: $($output.Result) $($errors.Result)" }
        return $output.Result
    } finally { $process.Dispose() }
}

try {
    Write-Host 'Checking repository and archive validation...'
    Assert-Equal (ConvertTo-PaperdeskRepository 'example/paperdesk') 'https://github.com/example/paperdesk' 'Accepts owner/repo'
    Assert-Equal (ConvertTo-PaperdeskRepository ' https://github.com/example/paperdesk.git/ ') 'https://github.com/example/paperdesk' 'Accepts a GitHub clone URL'
    foreach ($invalid in 'https://example.com/a/b', 'example/../bad', 'example/repo?x=1', 'example/.', 'example/repo;whoami') {
        Assert-Fails { ConvertTo-PaperdeskRepository $invalid } 'public GitHub'
    }
    foreach ($invalid in '..', '../file', '.git', '.runtime', '.paperdesk-install.json', '.local-server.json', 'file.', 'file:stream') {
        Assert-Fails { Assert-PaperdeskEntry $invalid } 'Invalid managed'
    }
    $unsafeArchive = Join-Path $testRoot 'unsafe.zip'
    $zip = [IO.Compression.ZipFile]::Open($unsafeArchive, [IO.Compression.ZipArchiveMode]::Create)
    $entry = $zip.CreateEntry('../escaped.txt')
    $writer = New-Object IO.StreamWriter($entry.Open())
    $writer.Write('unsafe')
    $writer.Dispose()
    $zip.Dispose()
    Assert-Fails { Expand-PaperdeskArchive $unsafeArchive (Join-Path $testRoot 'unsafe-extract') } 'unsafe archive path'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $testRoot 'escaped.txt'))) 'Archive cannot escape extraction folder'

    $firstArchive = New-TestArchive '1.0.0' -ObsoleteFile
    $secondArchive = New-TestArchive '2.0.0'
    $brokenArchive = New-TestArchive '3.0.0' -BrokenBuild
    # Exercise spaces, apostrophes, shell punctuation, and non-Latin folder names.
    $folderName = "Paperdesk user's app & (test) " + [char]0x05E9 + [char]0x05DC + [char]0x05D5 + [char]0x05DD
    $destination = Join-Path $testRoot $folderName
    New-Item -ItemType Directory -Path $destination | Out-Null
    Copy-Item -LiteralPath (Join-Path $project 'Install Paperdesk.cmd') -Destination $destination
    [IO.File]::WriteAllText((Join-Path $destination 'my-document.paperdesk'), 'personal document')

    Write-Host 'Checking first-time installation and the actual Windows shortcut...'
    $script:archive = $firstArchive
    Invoke-PaperdeskInstall -Directory $destination -Repository 'example/paperdesk' -DesktopDirectory $desktop
    Assert-Equal (Read-TestFile (Join-Path $destination 'dist\index.html')) '1.0.0' 'Build output installed directly in destination'
    Assert-True (Test-Path -LiteralPath (Join-Path $destination 'Update Paperdesk.cmd')) 'Updater installed'
    Assert-Equal (Read-TestFile (Join-Path $destination 'my-document.paperdesk')) 'personal document' 'Existing document retained'
    $state = Get-Content -LiteralPath (Join-Path $destination '.paperdesk-install.json') -Raw | ConvertFrom-Json
    Assert-Equal $state.repository 'https://github.com/example/paperdesk' 'Repository remembered'
    Assert-Equal $state.branch 'main' 'Main branch remembered'
    $shortcut = [Paperdesk.Shortcut]::Read((Join-Path $desktop 'Paperdesk.lnk'))
    Assert-Equal $shortcut[0] (Join-Path $destination 'Start Paperdesk.cmd') 'Shortcut launches the installed app'
    Assert-Equal $shortcut[1] $destination 'Shortcut has the app working directory'
    Assert-Equal $shortcut[2] (Join-Path $destination 'public\paperdesk.ico') 'Shortcut uses the application icon'

    Write-Host 'Checking updates, deleted source files, and private files...'
    New-Item -ItemType Directory -Path (Join-Path $destination '.runtime') | Out-Null
    [IO.File]::WriteAllText((Join-Path $destination '.runtime\keep.txt'), 'private runtime')
    $script:archive = $secondArchive
    Invoke-PaperdeskInstall -Directory $destination -Update -DesktopDirectory $desktop
    Assert-Equal (Read-TestFile (Join-Path $destination 'dist\index.html')) '2.0.0' 'Update builds the newest main'
    Assert-Equal (Read-TestFile (Join-Path $destination 'src\version.txt')) '2.0.0' 'Update replaces application sources'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $destination 'obsolete.txt'))) 'Update removes deleted top-level app files'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $destination 'src\obsolete.txt'))) 'Update removes deleted nested app files'
    Assert-Equal (Read-TestFile (Join-Path $destination '.runtime\keep.txt')) 'private runtime' 'Private runtime retained'
    Assert-Equal (Read-TestFile (Join-Path $destination 'my-document.paperdesk')) 'personal document' 'User document retained after update'

    Write-Host 'Checking failed builds and downloads leave the app intact...'
    $goodState = Read-TestFile (Join-Path $destination '.paperdesk-install.json')
    $script:archive = $brokenArchive
    Assert-Fails { Invoke-PaperdeskInstall -Directory $destination -Update -DesktopDirectory $desktop } 'build failed'
    Assert-Equal (Read-TestFile (Join-Path $destination 'dist\index.html')) '2.0.0' 'Failed build retains previous build'
    Assert-Equal (Read-TestFile (Join-Path $destination '.paperdesk-install.json')) $goodState 'Failed build retains previous state'
    $script:archive = $null
    Assert-Fails { Invoke-PaperdeskInstall -Directory $destination -Update -DesktopDirectory $desktop } 'download failure'
    Assert-Equal (Read-TestFile (Join-Path $destination 'src\version.txt')) '2.0.0' 'Failed download retains previous source'
    Assert-Equal @(Get-ChildItem -LiteralPath $destination -Directory -Force | Where-Object { $_.Name -like '.paperdesk-setup-*' }).Count 0 'Temporary setup folders cleaned'

    Write-Host 'Checking replacement failure restores removed and overwritten files...'
    $rollback = Join-Path $testRoot 'rollback'
    $rollbackStage = Join-Path $rollback 'stage'
    $rollbackSource = Join-Path $rollbackStage 'source'
    New-Item -ItemType Directory -Path $rollbackSource -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $rollback 'app.txt'), 'old app')
    [IO.File]::WriteAllText((Join-Path $rollback 'removed.txt'), 'old removed')
    [IO.File]::WriteAllText((Join-Path $rollbackSource 'app.txt'), 'new app')
    Assert-Fails { Install-PaperdeskEntries $rollback $rollbackSource $rollbackStage @('app.txt', 'removed.txt') @('app.txt', 'missing.txt') } 'previous version was restored'
    Assert-Equal (Read-TestFile (Join-Path $rollback 'app.txt')) 'old app' 'Rollback restores replaced file'
    Assert-Equal (Read-TestFile (Join-Path $rollback 'removed.txt')) 'old removed' 'Rollback restores deleted file'

    Write-Host 'Checking active editor, concurrent setup, and checkout protection...'
    $recordPath = Join-Path $destination '.local-server.json'
    @{ pid = 1234; workspace = 'test-workspace' } | ConvertTo-Json | Set-Content -LiteralPath $recordPath
    function Invoke-RestMethod { return @{ app = 'paperdesk'; pid = 1234; workspace = 'test-workspace'; lifecycle = @{ windows = 1 } } }
    $beforeDownloads = $script:downloads
    Assert-Fails { Invoke-PaperdeskInstall -Directory $destination -Update -DesktopDirectory $desktop } 'Close all Paperdesk windows'
    Assert-Equal $script:downloads $beforeDownloads 'Open editor is detected before downloading or changing files'
    Remove-Item -LiteralPath $recordPath
    Remove-Item Function:\Invoke-RestMethod
    $heldLock = [IO.File]::Open((Join-Path $destination '.paperdesk-install.lock'), [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    try { Assert-Fails { Invoke-PaperdeskInstall -Directory $destination -Update -DesktopDirectory $desktop } 'Another Paperdesk setup' }
    finally { $heldLock.Dispose() }
    $checkout = Join-Path $testRoot 'checkout'
    New-Item -ItemType Directory -Path (Join-Path $checkout '.git') -Force | Out-Null
    Assert-Fails { Invoke-PaperdeskInstall -Directory $checkout -Repository 'example/paperdesk' -DesktopDirectory $desktop } 'developer Git checkout'
    $empty = Join-Path $testRoot 'empty'
    New-Item -ItemType Directory -Path $empty | Out-Null
    Assert-Fails { Invoke-PaperdeskInstall -Directory $empty -Update -DesktopDirectory $desktop } 'not been installed'

    Write-Host 'Checking local-file collisions and saved-state validation...'
    $script:archive = $firstArchive
    [IO.File]::WriteAllText((Join-Path $empty 'package.json'), 'user file')
    Assert-Fails { Invoke-PaperdeskInstall -Directory $empty -Repository 'example/paperdesk' -DesktopDirectory $desktop } 'not managed by this installer'
    Assert-Equal (Read-TestFile (Join-Path $empty 'package.json')) 'user file' 'Installer does not overwrite a conflicting user file'
    @{ schemaVersion = 1; repository = 'example/paperdesk'; branch = 'main'; managedEntries = @('../outside') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $empty '.paperdesk-install.json')
    Assert-Fails { Invoke-PaperdeskInstall -Directory $empty -Update -DesktopDirectory $desktop } 'Invalid managed'

    Write-Host 'Checking private runtime download rejects invalid checksums...'
    $originalDownload = ${function:Receive-PaperdeskFile}
    function Receive-PaperdeskFile([string] $Uri, [string] $Destination) {
        if ($Uri.EndsWith('/SHASUMS256.txt')) {
            [IO.File]::WriteAllText($Destination, (('0' * 64) + '  node-v24.0.0-win-x64.zip' + "`n" + ('0' * 64) + '  node-v24.0.0-win-arm64.zip'))
        } else { [IO.File]::WriteAllText($Destination, 'corrupt runtime archive') }
    }
    $savedPath = $env:PATH
    try {
        $nodeDirectory = Split-Path -Parent (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
        $env:PATH = (($savedPath -split ';') | Where-Object { $_.TrimEnd('\') -ine $nodeDirectory.TrimEnd('\') }) -join ';'
        Assert-Fails { Get-PaperdeskRuntime $empty $empty } 'SHA-256 check'
    } finally {
        $env:PATH = $savedPath
        ${function:Receive-PaperdeskFile} = $originalDownload
    }

    Write-Host 'Checking successful private runtime installation and the Start/Stop launchers...'
    $systemRuntime = Find-PaperdeskNode $testRoot
    $architecture = 'x64'
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { $architecture = 'arm64' }
    $runtimeName = "node-v24.0.0-win-$architecture"
    $runtimeSource = Join-Path $testRoot $runtimeName
    $npmDirectory = Join-Path $runtimeSource 'node_modules\npm\bin'
    New-Item -ItemType Directory -Path $npmDirectory -Force | Out-Null
    Copy-Item -LiteralPath $systemRuntime.Node -Destination (Join-Path $runtimeSource 'node.exe')
    # Keep the runtime fixture small by forwarding npm to this machine's npm CLI.
    [IO.File]::WriteAllText((Join-Path $npmDirectory 'npm-cli.js'), ('require(' + ($systemRuntime.Npm | ConvertTo-Json -Compress) + ');'))
    $script:runtimeArchive = Join-Path $testRoot 'runtime.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($runtimeSource, $script:runtimeArchive, [IO.Compression.CompressionLevel]::Fastest, $true)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($script:runtimeArchive)
    try { $runtimeHash = [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $algorithm.Dispose() }
    $script:runtimeChecksums = "$runtimeHash  $runtimeName.zip"
    $script:runtimeDownloads = 0
    function Receive-PaperdeskFile([string] $Uri, [string] $Destination) {
        if ($Uri.EndsWith('/main.zip')) { Copy-Item -LiteralPath $script:archive -Destination $Destination }
        elseif ($Uri.EndsWith('/SHASUMS256.txt')) { [IO.File]::WriteAllText($Destination, $script:runtimeChecksums) }
        else { $script:runtimeDownloads++; Copy-Item -LiteralPath $script:runtimeArchive -Destination $Destination }
    }
    $privateDestination = Join-Path $testRoot ('Private runtime ' + $folderName)
    New-Item -ItemType Directory -Path $privateDestination | Out-Null
    try {
        $env:PATH = (($savedPath -split ';') | Where-Object { $_.TrimEnd('\') -ine (Split-Path -Parent $systemRuntime.Node).TrimEnd('\') }) -join ';'
        $script:archive = $firstArchive
        Invoke-PaperdeskInstall -Directory $privateDestination -Repository 'example/paperdesk' -DesktopDirectory $desktop
        Assert-Equal $script:runtimeDownloads 1 'Missing Node triggers a single private runtime download'
        $privateNode = Join-Path $privateDestination '.runtime\node\node.exe'
        Assert-True (Test-Path -LiteralPath $privateNode) 'Private runtime installed inside app folder'
        Assert-Equal (Read-TestFile (Join-Path $privateDestination 'dist\index.html')) '1.0.0' 'Private runtime builds the app'
        Invoke-TestCommandFile (Join-Path $privateDestination 'Start Paperdesk.cmd') | Out-Null
        Invoke-TestCommandFile (Join-Path $privateDestination 'Stop Paperdesk.cmd') | Out-Null
        Assert-Equal (Read-TestFile (Join-Path $privateDestination 'started-with.txt')) $privateNode 'Start launcher uses the private runtime'
        Assert-Equal (Read-TestFile (Join-Path $privateDestination 'stopped-with.txt')) $privateNode 'Stop launcher uses the private runtime'
        $script:archive = $secondArchive
        Invoke-PaperdeskInstall -Directory $privateDestination -Update -DesktopDirectory $desktop
        Assert-Equal $script:runtimeDownloads 1 'Update reuses the private runtime'
        Assert-Equal (Read-TestFile (Join-Path $privateDestination 'dist\index.html')) '2.0.0' 'Private runtime handles subsequent updates'
    } finally {
        $env:PATH = $savedPath
        ${function:Receive-PaperdeskFile} = $originalDownload
    }

    Write-Host 'Checking standalone .cmd installation, update, and self-replacement...'
    $commandDestination = Join-Path $testRoot ('Command ' + $folderName)
    New-Item -ItemType Directory -Path $commandDestination | Out-Null
    # Only the download and desktop destination are redirected in the subprocess.
    # The normal batch wrapper runs and replaces itself with the archive's copy.
    $injection = @'
function Receive-PaperdeskFile([string] $Uri, [string] $Destination) {
    Copy-Item -LiteralPath $env:PAPERDESK_TEST_ARCHIVE -Destination $Destination -ErrorAction Stop
}
'@
    $harness = $installerText
    $harness = $harness.Replace('# Dot-sourcing the payload', $injection + "`r`n# Dot-sourcing the payload")
    $harness = $harness.Replace('Invoke-PaperdeskInstall -Directory $Directory -Repository $Repository -Update:$Update', 'Invoke-PaperdeskInstall -Directory $Directory -Repository $Repository -Update:$Update -DesktopDirectory $env:PAPERDESK_TEST_DESKTOP')
    $commandInstaller = Join-Path $commandDestination 'Install Paperdesk.cmd'
    $env:PAPERDESK_TEST_DESKTOP = $desktop
    $env:PAPERDESK_TEST_ARCHIVE = $firstArchive
    [IO.File]::WriteAllText($commandInstaller, $harness)
    $output = Invoke-TestCommandFile $commandInstaller
    Assert-True ($output.Contains('Paperdesk is ready.')) 'Standalone installer completes'
    Assert-Equal (Read-TestFile (Join-Path $commandDestination 'dist\index.html')) '1.0.0' 'Standalone installer builds and installs'
    Assert-Equal (Read-TestFile $commandInstaller) $installerText 'Standalone installer can replace its own command file'
    $env:PAPERDESK_TEST_ARCHIVE = $secondArchive
    [IO.File]::WriteAllText($commandInstaller, $harness)
    $output = Invoke-TestCommandFile (Join-Path $commandDestination 'Update Paperdesk.cmd')
    Assert-True ($output.Contains('Paperdesk is ready.')) 'Standalone updater completes'
    Assert-Equal (Read-TestFile (Join-Path $commandDestination 'dist\index.html')) '2.0.0' 'Standalone updater uses the saved repository'
    Assert-Equal (Read-TestFile $commandInstaller) $installerText 'Standalone updater replaces the installer command safely'

    Write-Host "PASS: $script:checks installer checks (offline, no changes to your Desktop)." -ForegroundColor Green
} finally {
    $env:npm_config_offline = $previousOffline
    $env:npm_config_loglevel = $previousLogLevel
    Remove-Item Env:\PAPERDESK_TEST_ARCHIVE, Env:\PAPERDESK_TEST_DESKTOP -ErrorAction SilentlyContinue
    Remove-PaperdeskEntry (Join-Path $project 'tmp') $testName
}
