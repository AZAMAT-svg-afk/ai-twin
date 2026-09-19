param(
    [string]$ApkPath = '',
    [string]$ExpectedApiUrl = '',
    [int]$ExpectedVersionCode = 0,
    [string]$ExpectedVersionName = '',
    [string]$ExpectedCertificateSha256 = '',
    [string]$ReportPath = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $ApkPath) { $ApkPath = Join-Path $projectRoot 'releases/ai-twin-android.apk' }
if (-not $ReportPath) { $ReportPath = Join-Path $projectRoot 'docs/android-artifact-results.json' }
$ApkPath = [IO.Path]::GetFullPath($ApkPath)
$ReportPath = [IO.Path]::GetFullPath($ReportPath)
if (-not (Test-Path -LiteralPath $ApkPath -PathType Leaf)) {
    throw 'The signed APK is missing. Complete scripts/build-android.ps1 before verifying it.'
}

if (-not $env:JAVA_HOME -or -not (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin/java.exe'))) {
    $knownJdk = 'C:/Program Files/Microsoft/jdk-21.0.7.6-hotspot'
    if (Test-Path -LiteralPath $knownJdk) { $env:JAVA_HOME = $knownJdk }
    else { throw 'Install JDK 21 and set JAVA_HOME before verifying Android.' }
}
$sdkRoot = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
$buildTools = Join-Path $sdkRoot 'build-tools/36.0.0'
$apkSigner = Join-Path $buildTools 'apksigner.bat'
$aapt = Join-Path $buildTools 'aapt.exe'
foreach ($tool in @($apkSigner, $aapt)) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) { throw "Android SDK build-tools 36.0.0 tool missing: $tool" }
}
$env:PATH = (Join-Path $env:JAVA_HOME 'bin') + ';' + $env:PATH
Add-Type -AssemblyName System.IO.Compression.FileSystem

$checks = [Collections.Generic.List[object]]::new()
$metadata = [ordered]@{}
$failure = $null
$apkFile = Get-Item -LiteralPath $ApkPath
$sha256 = (Get-FileHash -LiteralPath $ApkPath -Algorithm SHA256).Hash.ToLowerInvariant()
function Assert-ArtifactCheck([string]$Name, [bool]$Passed, [string]$Reason) {
    $checks.Add([pscustomobject]@{ name = $Name; passed = $Passed })
    if (-not $Passed) { throw $Reason }
}
function Read-BadgingValue([string]$Text, [string]$Pattern, [string]$Name) {
    $found = [regex]::Match($Text, $Pattern, [Text.RegularExpressions.RegexOptions]::Multiline)
    if (-not $found.Success) { throw "APK metadata missing: $Name" }
    return $found.Groups[1].Value
}

try {
    $signatureOutput = (& $apkSigner verify --verbose --print-certs $ApkPath 2>&1 | Out-String)
    Assert-ArtifactCheck 'APK signature verifies' ($LASTEXITCODE -eq 0) 'apksigner rejected the APK signature.'
    $certificateDigest = [regex]::Match($signatureOutput, 'Signer #1 certificate SHA-256 digest:\s*([0-9a-fA-F]+)')
    if ($certificateDigest.Success) { $metadata.certificateSha256 = $certificateDigest.Groups[1].Value.ToLowerInvariant() }
    if ($ExpectedCertificateSha256) {
        Assert-ArtifactCheck 'Signing certificate matches the previous release' ($certificateDigest.Success -and $metadata.certificateSha256 -eq $ExpectedCertificateSha256.ToLowerInvariant()) 'The signing certificate changed; this APK cannot update the previous installation.'
    }
    Assert-ArtifactCheck 'Signing certificate is not the Android debug certificate' (-not ($signatureOutput -match 'Signer #\d+ certificate DN:.*CN=Android Debug')) 'The APK uses the standard Android debug signing certificate.'

    $badging = (& $aapt dump badging $ApkPath 2>&1 | Out-String)
    Assert-ArtifactCheck 'APK manifest can be read' ($LASTEXITCODE -eq 0) 'aapt could not read the APK manifest.'
    $metadata.package = Read-BadgingValue $badging "^package: name='([^']+)'" 'package'
    $metadata.versionCode = Read-BadgingValue $badging "^package:.*versionCode='([^']+)'" 'versionCode'
    $metadata.versionName = Read-BadgingValue $badging "^package:.*versionName='([^']+)'" 'versionName'
    if ($ExpectedVersionCode -gt 0) {
        Assert-ArtifactCheck 'Expected Android version code is packaged' ([int]$metadata.versionCode -eq $ExpectedVersionCode) 'The APK contains an unexpected Android version code.'
    }
    if ($ExpectedVersionName) {
        Assert-ArtifactCheck 'Expected application version is packaged' ($metadata.versionName -eq $ExpectedVersionName) 'The APK contains an unexpected application version.'
    }
    $metadata.minSdk = [int](Read-BadgingValue $badging "^sdkVersion:'(\d+)'" 'minSdk')
    $metadata.targetSdk = [int](Read-BadgingValue $badging "^targetSdkVersion:'(\d+)'" 'targetSdk')
    $metadata.debuggable = [bool]($badging -match '(?m)^application-debuggable')
    Assert-ArtifactCheck 'Expected application package' ($metadata.package -eq 'app.aitwin.mobile') 'Unexpected Android application package.'
    Assert-ArtifactCheck 'Release manifest is not debuggable' (-not $metadata.debuggable) 'The APK manifest enables debugging.'
    Assert-ArtifactCheck 'Minimum Android SDK is at least 24' ($metadata.minSdk -ge 24) 'The APK minimum SDK is lower than 24.'
    Assert-ArtifactCheck 'Internet permission is declared' ($badging -match "uses-permission: name='android.permission.INTERNET'") 'The APK cannot access its API without the Internet permission.'

    $manifest = (& $aapt dump xmltree $ApkPath AndroidManifest.xml 2>&1 | Out-String)
    Assert-ArtifactCheck 'Compiled manifest can be inspected' ($LASTEXITCODE -eq 0) 'aapt could not inspect the compiled manifest.'
    $cleartext = [regex]::Match($manifest, 'android:usesCleartextTraffic\([^)]*\)=\(type 0x12\)(0x[0-9a-fA-F]+)')
    $metadata.cleartextTraffic = if ($cleartext.Success) { $cleartext.Groups[1].Value -ne '0x0' } else { $null }
    if ($ExpectedApiUrl -like 'http://*') {
        Assert-ArtifactCheck 'HTTP preview API is allowed by the manifest' ($metadata.cleartextTraffic -eq $true) 'The embedded HTTP API needs cleartext traffic enabled in this preview APK.'
    } elseif ($ExpectedApiUrl -like 'https://*') {
        Assert-ArtifactCheck 'Public HTTPS build disables cleartext traffic' ($metadata.cleartextTraffic -eq $false) 'The public HTTPS APK must explicitly disable cleartext traffic.'
    }

    $archive = [IO.Compression.ZipFile]::OpenRead($ApkPath)
    try {
        $entries = @($archive.Entries | ForEach-Object { $_.FullName })
        $architectures = @($entries | ForEach-Object {
            if ($_ -match '^lib/([^/]+)/[^/]+\.so$') { $Matches[1] }
        } | Sort-Object -Unique)
        $metadata.architectures = $architectures
        Assert-ArtifactCheck 'ARM64 and ARMv7 native libraries are packaged' (($architectures -contains 'arm64-v8a') -and ($architectures -contains 'armeabi-v7a')) 'Both ARM64 and ARMv7 libraries are required.'
        $privateFiles = @($entries | Where-Object { $_ -match '(?i)\.(p12|jks|keystore)$|(^|/)credentials\.json$' })
        Assert-ArtifactCheck 'No signing key or credentials file is packaged' ($privateFiles.Count -eq 0) 'A private signing or credentials file was found in the APK.'
        $bundle = $archive.GetEntry('assets/index.android.bundle')
        Assert-ArtifactCheck 'JavaScript bundle is embedded' ($null -ne $bundle -and $bundle.Length -gt 8) 'The APK has no embedded application bundle.'
        $metadata.bundleBytes = $bundle.Length
        $bundleStream = $bundle.Open()
        $buffer = [IO.MemoryStream]::new()
        try {
            $bundleStream.CopyTo($buffer)
            $bundleBytes = $buffer.ToArray()
        } finally {
            $bundleStream.Dispose()
            $buffer.Dispose()
        }
        # React Native JSBundleType.cpp defines HermesBCBundleMagicNumber as
        # 0x1F1903C103BC1FC6. Hermes stores this header in little-endian order.
        $metadata.bundleFormat = if ([BitConverter]::ToString($bundleBytes, 0, 8) -eq 'C6-1F-BC-03-C1-03-19-1F') { 'Hermes bytecode' } else { 'unknown' }
        Assert-ArtifactCheck 'Embedded bundle is Hermes bytecode' ($metadata.bundleFormat -eq 'Hermes bytecode') 'The embedded application bundle is not Hermes bytecode.'
        if ($ExpectedApiUrl) {
            $metadata.expectedApiUrl = $ExpectedApiUrl
            # Search only for the caller-provided public URL; never print bundle contents.
            $containsApiUrl = [Text.Encoding]::ASCII.GetString($bundleBytes).Contains($ExpectedApiUrl)
            Assert-ArtifactCheck 'Expected API URL is embedded' $containsApiUrl 'The expected API URL was not found in the packaged application bundle.'
        }
    } finally { $archive.Dispose() }
} catch {
    $failure = $_.Exception.Message
} finally {
    $report = [ordered]@{
        passed = $null -eq $failure
        checkedAt = [DateTime]::UtcNow.ToString('o')
        apk = $ApkPath
        bytes = $apkFile.Length
        sha256 = $sha256
        metadata = $metadata
        checks = @($checks.ToArray())
        limitation = 'Static APK inspection only. Installation and runtime behavior on a physical Android device have not been tested.'
    }
    if ($failure) { $report.error = $failure }
    $reportDirectory = [IO.Path]::GetDirectoryName($ReportPath)
    New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null
    [IO.File]::WriteAllText($ReportPath, ($report | ConvertTo-Json -Depth 8) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
}
if ($failure) { throw "$failure See the report: $ReportPath" }
Write-Output "Android artifact verification passed: $ApkPath"
Write-Output "SHA256: $sha256"
Write-Output "Report: $ReportPath"
