param(
    [Parameter(Mandatory=$true)][string]$PackageDirectory,
    [string]$InstallerPath = '',
    [ValidatePattern('^$|^[A-Fa-f0-9]{40}$')][string]$PublisherThumbprint = '',
    [string]$TimestampUrl = 'http://timestamp.digicert.com',
    [string]$PfxPath = '',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
if (-not $DryRun -and [string]::IsNullOrWhiteSpace($PublisherThumbprint)) {
    throw 'Signing blocked: -PublisherThumbprint (40-hex) is required unless -DryRun is specified.'
}

$packageRoot = (Resolve-Path -LiteralPath $PackageDirectory).Path
$nativeDir = $null
foreach ($candidate in @('resources/app.asar.unpacked/native', 'resources/app/native')) {
    $candidatePath = Join-Path $packageRoot $candidate
    if (Test-Path -LiteralPath $candidatePath -PathType Container) {
        $nativeDir = $candidate
        break
    }
}
if ($null -eq $nativeDir) {
    throw 'Signing blocked: missing native helper directory under resources/app.asar.unpacked/native or resources/app/native'
}

$relativeTargets = @(
    'Latham.exe',
    "$nativeDir/Latham.NativeHost.exe",
    "$nativeDir/Latham.DesktopAgent.exe",
    "$nativeDir/Latham.ComputerAgent.exe",
    "$nativeDir/Latham.ControlKey.exe",
    "$nativeDir/Latham.SpeechDetector.exe",
    "$nativeDir/Latham.ImageOcr.exe"
)

$speechRuntimeDir = Join-Path $packageRoot 'resources/native/speech'
if (-not (Test-Path -LiteralPath $speechRuntimeDir -PathType Container)) {
    throw 'Signing blocked: missing bundled speech runtime directory at resources/native/speech'
}
$speechBinaries = Get-ChildItem -LiteralPath $speechRuntimeDir -Recurse -File | Where-Object { $_.Extension -in '.dll', '.node' } | Sort-Object FullName
if ($speechBinaries.Count -eq 0) {
    throw 'Signing blocked: no native .dll/.node binaries found under resources/native/speech'
}
foreach ($binary in $speechBinaries) {
    $relativeTargets += $binary.FullName.Substring($packageRoot.Length + 1).Replace('\', '/')
}

$reasoningRuntimeDir = Join-Path $packageRoot 'resources/native/reasoning'
if (-not (Test-Path -LiteralPath $reasoningRuntimeDir -PathType Container)) {
    throw 'Signing blocked: missing bundled reasoning runtime directory at resources/native/reasoning'
}
$reasoningServer = Join-Path $reasoningRuntimeDir 'llama-server.exe'
if (-not (Test-Path -LiteralPath $reasoningServer -PathType Leaf)) {
    throw 'Signing blocked: missing bundled reasoning executable at resources/native/reasoning/llama-server.exe'
}
$relativeTargets += 'resources/native/reasoning/llama-server.exe'

$reasoningDlls = Get-ChildItem -LiteralPath $reasoningRuntimeDir -Recurse -File | Where-Object { $_.Extension -eq '.dll' } | Sort-Object FullName
if ($reasoningDlls.Count -eq 0) {
    throw 'Signing blocked: no native .dll binaries found under resources/native/reasoning'
}
foreach ($dll in $reasoningDlls) {
    $relativeTargets += $dll.FullName.Substring($packageRoot.Length + 1).Replace('\', '/')
}

$targets = @()
foreach ($rel in $relativeTargets) {
    $full = Join-Path $packageRoot $rel
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
        throw "Signing blocked: required product binary missing: $rel"
    }
    $targets += $full
}

if (-not [string]::IsNullOrWhiteSpace($InstallerPath)) {
    if (-not (Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {
        throw "Signing blocked: installer missing at $InstallerPath"
    }
    $targets += (Resolve-Path -LiteralPath $InstallerPath).Path
}

if ($DryRun) {
    $output = [ordered]@{
        dryRun = $true
        count = $targets.Count
        timestampUrl = $TimestampUrl
        targets = $targets
    }
    $output | ConvertTo-Json -Depth 4
    exit 0
}

$signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
if ($null -eq $signtool) {
    throw 'Signing blocked: signtool.exe not found on PATH.'
}

$authArgs = @()
if (-not [string]::IsNullOrWhiteSpace($PfxPath)) {
    if (-not (Test-Path -LiteralPath $PfxPath -PathType Leaf)) {
        throw "Signing blocked: PFX file not found at $PfxPath"
    }
    $pfxPassword = $env:LATHAM_SIGNING_PFX_PASSWORD
    if ([string]::IsNullOrEmpty($pfxPassword)) {
        throw 'Signing blocked: LATHAM_SIGNING_PFX_PASSWORD environment variable is required when -PfxPath is specified.'
    }
    $authArgs = @('/f', $PfxPath, '/p', $pfxPassword)
} else {
    $authArgs = @('/sha1', $PublisherThumbprint)
}

foreach ($target in $targets) {
    & $signtool.Source sign /fd SHA256 /tr $TimestampUrl /td SHA256 @authArgs $target
    if ($LASTEXITCODE -ne 0) {
        throw "Signing blocked: signtool.exe failed on $target (exit $LASTEXITCODE)"
    }
}

$checkScript = Join-Path $PSScriptRoot 'check-release-signatures.ps1'
$checkParams = @{
    PackageDirectory = $packageRoot
    PublisherThumbprint = $PublisherThumbprint
}
if (-not [string]::IsNullOrWhiteSpace($InstallerPath)) {
    $checkParams.InstallerPath = (Resolve-Path -LiteralPath $InstallerPath).Path
}
& $checkScript @checkParams
