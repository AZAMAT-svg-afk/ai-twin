# Android APK

The local Android build uses the existing Expo 57 / React Native 0.86 project. It produces a signed **release APK with embedded JavaScript and Hermes**; Expo Go and Metro are not required on the phone.

## Build on Windows

Requirements: Node 24+, JDK 21, Android SDK and accepted SDK licenses. The SDK versions come from the installed Expo/React Native Gradle plugins; Gradle downloads missing dependencies when needed.

From the `ai-twin` directory:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -ApiUrl 'http://192.168.0.177:4318/api'
```

The script generates native files with Expo prebuild, loads persistent local signing credentials, runs `:app:assembleRelease` for `arm64-v8a` and `armeabi-v7a`, and copies the result to:

- `releases/ai-twin-android.apk`
- `releases/ai-twin-android.apk.sha256`

On Windows the config plugin puts CMake staging files under a short, project-specific directory in Gradle's user cache and caps object paths at 240 characters. This avoids Ninja failures in deeply nested workspaces without moving source files or modifying dependencies. The public API URL is a Gradle bundle input so changing it invalidates the embedded JavaScript bundle. See [CMake object path limits](https://cmake.org/cmake/help/latest/variable/CMAKE_OBJECT_PATH_MAX.html).

`-PrepareOnly` generates the native project without compiling it. `-SkipPrebuild` reuses an already generated native project for a subsequent JavaScript-only rebuild. Do not use `-SkipPrebuild` after changing native dependencies, config plugins, signing options, or the cleartext policy.

The dedicated private signing key and credentials are stored in `.tools/android-signing/`, which is ignored by Git. Keep these files together and back them up privately to preserve the ability to install future updates over this APK. The script refuses to silently replace an incomplete signing pair. No key/password is embedded in application JavaScript or committed to source control. This is a locally signed preview, not a Google Play publication.

For a deployed HTTPS backend:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -ApiUrl 'https://your-domain.example/api' -HttpsOnly
```

## Install and connect

Transfer the APK to an Android phone, open it, and allow installation from the chosen browser or file manager when Android asks. The two included CPU architectures cover ARM Android phones; this artifact does not include an x86 emulator build.

The LAN preview is configured for `http://192.168.0.177:4318/api`. Both the computer running the API/Ollama and the phone must be on the same reachable network. Keep that computer and the API/AI processes running. A mobile-data connection cannot reach a private `192.168.x.x` address. If the address changes, use the server address setting on the sign-in screen.

The preview permits HTTP so the LAN API is reachable on Android. HTTP does not encrypt network traffic; use the preview on a trusted private network. The `-HttpsOnly` build disables cleartext HTTP and is the appropriate build policy for a public deployment. Changing the API address does not itself create or host a public server.

Accounts, synchronization and AI replies use the backend. The APK contains the client, not the Ollama model. A working public HTTPS backend with a running AI service is required before this app can serve users outside the local network or remain online while this computer is off.

## Verification

Verify the copied artifact with Android SDK build tools:

```powershell
& "$env:ANDROID_HOME/build-tools/37.0.0/apksigner.bat" verify --verbose --print-certs releases/ai-twin-android.apk
Get-FileHash releases/ai-twin-android.apk -Algorithm SHA256
```

On 19 September 2026 the signed release build succeeded. The copied APK is 41,612,827 bytes (about 40 MiB), package `app.aitwin.mobile`, version `0.1.0` / code `1`, min SDK 24 (Android 7.0+), target SDK 36, with debugging disabled. Both ARM ABIs and the Hermes application bundle are present. Signature, embedded API address, cleartext policy and absence of signing credential files passed all 14 artifact checks. [Artifact report](android-artifact-results.json).

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-android.ps1 -ExpectedApiUrl 'http://192.168.0.177:4318/api'
```

With the local API running, phones on the same network can download it from `http://192.168.0.177:4318/api/downloads/android.apk`. The real GET and HEAD returned 200 and downloaded bytes matched the local SHA256: `881e4a7075db7158681e15cc3be4f6f16201696b4b91ed54bd40114f0515e9fd`. [Download report](android-download-results.json).

Build and artifact checks do not establish that every feature works on a physical device. No physical Android device was attached; installation, launch, device performance, native keyboard/TTS/sharing and lifecycle behavior remain untested on hardware. No public hosting or always-on AI server has been deployed.

References: [Expo local release builds](https://docs.expo.dev/guides/local-app-production/), [Expo APK builds](https://docs.expo.dev/build-reference/apk/), [Android app signing](https://developer.android.com/studio/publish/app-signing).
