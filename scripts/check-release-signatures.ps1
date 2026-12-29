param(
    [Parameter(Mandatory=$true)][string]$PackageDirectory,
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-Fa-f0-9]{40}$')][string]$PublisherThumbprint,
    [string]$InstallerPath = ''
)
$ErrorActionPreference = 'Stop'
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
    throw "Release blocked: missing native helper directory under resources/app.asar.unpacked/native or resources/app/native"
}

$files = @(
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
    throw "Release blocked: missing bundled speech runtime directory at resources/native/speech"
}
$nativeBinaries = Get-ChildItem -LiteralPath $speechRuntimeDir -Recurse -File | Where-Object { $_.Extension -in '.dll', '.node' }
if ($nativeBinaries.Count -eq 0) {
    throw "Release blocked: no native .dll/.node binaries found under resources/native/speech"
}
foreach ($binary in $nativeBinaries) {
    $relative = $binary.FullName.Substring($packageRoot.Length + 1).Replace('\', '/')
    $files += $relative
}

$reasoningRuntimeDir = Join-Path $packageRoot 'resources/native/reasoning'
if (-not (Test-Path -LiteralPath $reasoningRuntimeDir -PathType Container)) {
    throw "Release blocked: missing bundled reasoning runtime directory at resources/native/reasoning"
}
$reasoningServer = Join-Path $reasoningRuntimeDir 'llama-server.exe'
if (-not (Test-Path -LiteralPath $reasoningServer -PathType Leaf)) {
    throw "Release blocked: missing bundled reasoning executable at resources/native/reasoning/llama-server.exe"
}
$files += 'resources/native/reasoning/llama-server.exe'
$reasoningDlls = Get-ChildItem -LiteralPath $reasoningRuntimeDir -Recurse -File | Where-Object { $_.Extension -eq '.dll' }
if ($reasoningDlls.Count -eq 0) {
    throw "Release blocked: no native .dll binaries found under resources/native/reasoning"
}
foreach ($dll in $reasoningDlls) {
    $relative = $dll.FullName.Substring($packageRoot.Length + 1).Replace('\', '/')
    $files += $relative
}

foreach ($file in $files) {
    $targetPath = Join-Path $packageRoot $file
    if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {
        throw "Release blocked: required product binary missing: $file"
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $targetPath
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $PublisherThumbprint -or $null -eq $signature.TimeStamperCertificate) {
        throw "Release blocked: missing valid timestamped expected-publisher signature on $file"
    }
}
$verifiedCount = $files.Count
if (-not [string]::IsNullOrWhiteSpace($InstallerPath)) {
    if (-not (Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {
        throw "Release blocked: required installer missing: $InstallerPath"
    }
    $installerSignature = Get-AuthenticodeSignature -LiteralPath $InstallerPath
    if ($installerSignature.Status -ne 'Valid' -or $installerSignature.SignerCertificate.Thumbprint -ne $PublisherThumbprint -or $null -eq $installerSignature.TimeStamperCertificate) {
        throw "Release blocked: missing valid timestamped expected-publisher signature on installer $InstallerPath"
    }
    $verifiedCount += 1
}
Write-Output "All $verifiedCount product executables, native binaries, and installer artifacts have valid timestamped expected-publisher signatures. Review archive hashes after signing."
