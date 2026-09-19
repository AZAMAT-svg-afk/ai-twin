param(
    [string]$ApiUrl = '',
    [switch]$HttpsOnly,
    [switch]$PrepareOnly,
    [switch]$SkipPrebuild
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$mobileRoot = Join-Path $projectRoot 'apps/mobile'
$privateRoot = Join-Path $projectRoot '.tools/android-signing'
$releaseRoot = Join-Path $projectRoot 'releases'
$credentialsPath = Join-Path $privateRoot 'credentials.json'
$keyStorePath = Join-Path $privateRoot 'ai-twin-release.p12'

if (-not $env:JAVA_HOME -or -not (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin/keytool.exe'))) {
    $knownJdk = 'C:/Program Files/Microsoft/jdk-21.0.7.6-hotspot'
    if (Test-Path -LiteralPath $knownJdk) { $env:JAVA_HOME = $knownJdk }
    else { throw 'Install JDK 21 and set JAVA_HOME before building Android.' }
}
if (-not $env:ANDROID_HOME) {
    $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android/Sdk'
}
if (-not (Test-Path -LiteralPath $env:ANDROID_HOME)) {
    throw 'Android SDK was not found. Set ANDROID_HOME to its installed location.'
}
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:PATH = (Join-Path $env:JAVA_HOME 'bin') + ';' + $env:PATH
$env:CI = '1'
$env:NODE_ENV = 'production'
$env:DEBUG = ''
$env:AI_TWIN_LOCAL_SIGNING = '1'
$env:AI_TWIN_ALLOW_CLEARTEXT = if ($HttpsOnly) { '0' } else { '1' }
if ($ApiUrl) { $env:EXPO_PUBLIC_API_URL = $ApiUrl }

New-Item -ItemType Directory -Path $privateRoot -Force | Out-Null
if ((Test-Path -LiteralPath $credentialsPath) -ne (Test-Path -LiteralPath $keyStorePath)) {
    throw 'The signing key and credentials must be restored together; refusing to change the app identity.'
}
if (-not (Test-Path -LiteralPath $credentialsPath)) {
    $random = [byte[]]::new(32)
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($random) } finally { $generator.Dispose() }
    $credentials = @{ alias = 'ai-twin-release'; password = [Convert]::ToBase64String($random) }
    $env:TWIN_RELEASE_STORE_PASSWORD = $credentials.password
    & (Join-Path $env:JAVA_HOME 'bin/keytool.exe') -genkeypair -noprompt -storetype PKCS12 -keystore $keyStorePath -alias $credentials.alias -storepass:env TWIN_RELEASE_STORE_PASSWORD -keypass:env TWIN_RELEASE_STORE_PASSWORD -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=AI Twin Preview, OU=Development, O=AI Twin'
    if ($LASTEXITCODE -ne 0) { throw 'Android signing key generation failed.' }
    [IO.File]::WriteAllText($credentialsPath, ($credentials | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}
$credentials = Get-Content -LiteralPath $credentialsPath -Raw | ConvertFrom-Json
$env:TWIN_RELEASE_STORE_FILE = $keyStorePath.Replace('\', '/')
$env:TWIN_RELEASE_STORE_PASSWORD = $credentials.password
$env:TWIN_RELEASE_KEY_ALIAS = $credentials.alias
$env:TWIN_RELEASE_KEY_PASSWORD = $credentials.password

if (-not $SkipPrebuild) {
    Push-Location $mobileRoot
    try {
        & npx.cmd expo prebuild --platform android --no-install
        if ($LASTEXITCODE -ne 0) { throw 'Expo Android prebuild failed.' }
    } finally { Pop-Location }
}

$androidRoot = Join-Path $mobileRoot 'android'
$sdkProperty = 'sdk.dir=' + $env:ANDROID_HOME.Replace('\', '/').Replace(':', '\:')
[IO.File]::WriteAllText((Join-Path $androidRoot 'local.properties'), $sdkProperty + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
if ($PrepareOnly) {
    Write-Output 'Android project prepared. Run this script without -PrepareOnly to build the signed APK.'
    return
}

Push-Location $androidRoot
try {
    & '.\gradlew.bat' ':app:assembleRelease' '--no-daemon' '--max-workers=2' '-PreactNativeArchitectures=arm64-v8a,armeabi-v7a' '-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m' '--console=plain'
    if ($LASTEXITCODE -ne 0) { throw 'Android release build failed.' }
} finally { Pop-Location }

$apk = Join-Path $androidRoot 'app/build/outputs/apk/release/app-release.apk'
if (-not (Test-Path -LiteralPath $apk)) { throw 'Gradle completed without the expected APK.' }
New-Item -ItemType Directory -Path $releaseRoot -Force | Out-Null
$destination = Join-Path $releaseRoot 'ai-twin-android.apk'
Copy-Item -LiteralPath $apk -Destination $destination -Force
$digest = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText((Join-Path $releaseRoot 'ai-twin-android.apk.sha256'), "$digest  ai-twin-android.apk`n", [Text.UTF8Encoding]::new($false))
Write-Output "Signed Android APK: $destination"
Write-Output "SHA256: $digest"
