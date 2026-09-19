const { withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');

module.exports = (config, { allowCleartext = false, localSigning = false } = {}) => {
  config = withAndroidManifest(config, (result) => {
    const application = result.modResults.manifest.application?.[0];
    if (!application) throw new Error('Android application element is missing');
    application.$['android:usesCleartextTraffic'] = String(allowCleartext);
    return result;
  });
  if (!localSigning) return config;
  return withAppBuildGradle(config, (result) => {
    if (result.modResults.language !== 'groovy') {
      throw new Error('Local Android signing expects the Expo Groovy Gradle template');
    }
    let source = result.modResults.contents;
    if (!source.includes('// AI Twin public API bundle input')) {
      source += `
// AI Twin public API bundle input: address-only changes must rebuild JavaScript.
tasks.configureEach { task ->
    if (task.name.startsWith('createBundle') && task.name.endsWith('JsAndAssets')) {
        task.inputs.property('twinPublicApiUrl', System.getenv('EXPO_PUBLIC_API_URL') ?: '')
    }
}
`;
    }
    if (!source.includes('// AI Twin Windows CMake paths')) {
      source += `
// AI Twin Windows CMake paths: keep generated C++ object paths below MAX_PATH.
if (System.getProperty('os.name').toLowerCase().contains('windows')) {
    android {
        externalNativeBuild {
            cmake {
                buildStagingDirectory new File(gradle.gradleUserHomeDir, 'cxx/' + Integer.toHexString(rootDir.absolutePath.hashCode()))
            }
        }
        defaultConfig {
            externalNativeBuild {
                cmake { arguments '-DCMAKE_OBJECT_PATH_MAX=240' }
            }
        }
    }
}
`;
    }
    if (!source.includes('// AI Twin local release signing')) {
      const marker = '    signingConfigs {';
      if (!source.includes(marker)) throw new Error('Android signingConfigs was not found');
      source = source.replace(marker, `${marker}
        // AI Twin local release signing: credentials stay outside source control.
        release {
            storeFile file(System.getenv('TWIN_RELEASE_STORE_FILE'))
            storePassword System.getenv('TWIN_RELEASE_STORE_PASSWORD')
            keyAlias System.getenv('TWIN_RELEASE_KEY_ALIAS')
            keyPassword System.getenv('TWIN_RELEASE_KEY_PASSWORD')
        }`);
    }
    const release = /(        release \{\r?\n(?:            \/\/[^\r\n]*\r?\n)*)            signingConfig signingConfigs\.debug/;
    if (release.test(source)) {
      source = source.replace(release, '$1            signingConfig signingConfigs.release');
    }
    if (!source.includes('signingConfig signingConfigs.release')) {
      throw new Error('Release signing configuration was not applied');
    }
    result.modResults.contents = source;
    return result;
  });
};
