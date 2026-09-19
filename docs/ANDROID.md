# Android APK

The local Android build uses the existing Expo 57 / React Native 0.86 project. It produces a signed **release APK with embedded JavaScript and Hermes**; Expo Go and Metro are not required on the phone.

## Build on Windows

Requirements: Node 24+, JDK 21, Android SDK and accepted SDK licenses. The SDK versions come from the installed Expo/React Native Gradle plugins; Gradle downloads missing dependencies when needed.

From the `ai-twin` directory:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -ApiUrl 'https://ai-twins.netlify.app/api' -HttpsOnly
```

The script generates native files with Expo prebuild, loads persistent local signing credentials, runs `:app:assembleRelease` for `arm64-v8a` and `armeabi-v7a`, and copies the result to:

- `releases/ai-twin-android.apk`
- `releases/ai-twin-android.apk.sha256`

On Windows the config plugin puts CMake staging files under a short, project-specific directory in Gradle's user cache and caps object paths at 240 characters. This avoids Ninja failures in deeply nested workspaces without moving source files or modifying dependencies. The public API URL is a Gradle bundle input so changing it invalidates the embedded JavaScript bundle. See [CMake object path limits](https://cmake.org/cmake/help/latest/variable/CMAKE_OBJECT_PATH_MAX.html).

`-PrepareOnly` generates the native project without compiling it. `-SkipPrebuild` reuses an already generated native project for a subsequent JavaScript-only rebuild. Do not use `-SkipPrebuild` after changing native dependencies, config plugins, signing options, or the cleartext policy.

The dedicated private signing key and credentials are stored in `.tools/android-signing/`, which is ignored by Git. Keep these files together and back them up privately to preserve the ability to install future updates over this APK. The script refuses to silently replace an incomplete signing pair. No key/password is embedded in application JavaScript or committed to source control. This is a locally signed preview, not a Google Play publication.

The configured public backend must separately provide working registration, persistence and AI routes. A static Netlify deployment and provider environment variables alone do not implement these routes. Changing the APK address does not establish that the public API is ready.

For a different deployed HTTPS backend:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -ApiUrl 'https://your-domain.example/api' -HttpsOnly
```

## Install and connect

Transfer the APK to an Android phone, open it, and allow installation from the chosen browser or file manager when Android asks. The two included CPU architectures cover ARM Android phones; this artifact does not include an x86 emulator build.

Version `0.1.1` / Android code `2` targets `https://ai-twins.netlify.app/api`. Install it over the earlier APK without uninstalling. The application ID and signing key must match the previous release. This update migrates only the previous preview endpoint `http://192.168.0.177:4318/api` in native builds configured for this public URL, clears that endpoint's credentials and offline copy, and asks users to sign in to the public server. It preserves other custom server addresses. Custom HTTP endpoints need to be changed to HTTPS in this release because its Android network policy disables cleartext. Local accounts and history are not uploaded or imported by this migration.

The previous `0.1.0` APK is retained locally as `releases/ai-twin-android-0.1.0.apk`. Its signing certificate SHA256 is `6ee048ee0eb676f91c2f669fa5f5419f1b912d60e2efd8a257d92aaebf91dbc8`; the updated release must use the same certificate.

The existing preview APK can also connect to a functioning HTTPS API through **Адрес сервера → Проверить подключение → Сохранить адрес**, without reinstalling. Changing server signs out locally, because credentials and cached account data belong to the original server.

### Earlier LAN preview

The earlier LAN preview is configured for `http://192.168.0.177:4318/api`. Both the computer running the API/Ollama and the phone must be on the same reachable network. Keep that computer and the API/AI processes running. A mobile-data connection cannot reach a private `192.168.x.x` address. If the address changes, use the server address setting on the sign-in screen.

The preview permits HTTP so the LAN API is reachable on Android. HTTP does not encrypt network traffic; use the preview on a trusted private network. The `-HttpsOnly` build disables cleartext HTTP and is the appropriate build policy for a public deployment. Changing the API address does not itself create or host a public server.

Accounts, synchronization and AI replies use the backend. The APK contains the client, not the Ollama model. A working public HTTPS backend with a running AI service is required before this app can serve users outside the local network or remain online while this computer is off.

## Verification

The `0.1.1` / code `2` HTTPS build completed successfully in 3 minutes 7 seconds on 20 September 2026 (local time). The APK is 41,613,703 bytes, with SHA256 `f838dd89810d037951d3e31e9ff26d1b66f9aaac97e018935fc690e1468d44b6`. All 17 artifact checks passed: expected public URL, version, unchanged signing certificate, cleartext disabled, release package, both ARM ABIs and embedded Hermes bundle. Mobile unit tests passed 28/28, including upgrade migration, custom-server preservation and a delayed-restore race; mobile TypeScript validation passed. These checks do not establish public backend availability.

Verify the updated APK's embedded address, HTTPS policy, version and signing identity:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-android.ps1 -ExpectedApiUrl 'https://ai-twins.netlify.app/api' -ExpectedVersionCode 2 -ExpectedVersionName '0.1.1' -ExpectedCertificateSha256 '6ee048ee0eb676f91c2f669fa5f5419f1b912d60e2efd8a257d92aaebf91dbc8'
```

You can also inspect it directly with Android SDK build tools:

```powershell
& "$env:ANDROID_HOME/build-tools/37.0.0/apksigner.bat" verify --verbose --print-certs releases/ai-twin-android.apk
Get-FileHash releases/ai-twin-android.apk -Algorithm SHA256
```

The earlier `0.1.0` / code `1` build on 19 September 2026 produced 41,612,827 bytes (about 40 MiB), package `app.aitwin.mobile`, min SDK 24 (Android 7.0+), target SDK 36, with debugging disabled. Both ARM ABIs and the Hermes application bundle were present. Its 14 static artifact checks passed. The verification script writes the current APK report to [android-artifact-results.json](android-artifact-results.json).

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-android.ps1 -ApkPath 'releases/ai-twin-android-0.1.0.apk' -ExpectedApiUrl 'http://192.168.0.177:4318/api' -ReportPath 'docs/android-preview-artifact-results.json'
```

With the local API running, phones on the same network can download the current local artifact from `http://192.168.0.177:4318/api/downloads/android.apk`. The earlier preview's real GET and HEAD returned 200 and downloaded bytes matched its SHA256: `881e4a7075db7158681e15cc3be4f6f16201696b4b91ed54bd40114f0515e9fd`. [Earlier preview download report](android-download-results.json). APK files are ignored by Git; serving an APK from Netlify requires explicitly publishing it as a download artifact.

Build and artifact checks do not establish that every feature works on a physical device. No physical Android device was attached; installation, launch, device performance, native keyboard/TTS/sharing and lifecycle behavior remain untested on hardware. Cloud API and AI availability must be verified separately from APK compilation.

References: [Expo local release builds](https://docs.expo.dev/guides/local-app-production/), [Expo APK builds](https://docs.expo.dev/build-reference/apk/), [Android app signing](https://developer.android.com/studio/publish/app-signing).
