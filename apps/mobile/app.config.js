const app = require('./app.json');

module.exports = () => ({
  ...app.expo,
  android: {
    ...app.expo.android,
    versionCode: 2,
    permissions: ['INTERNET'],
  },
  plugins: [
    ...(app.expo.plugins || []),
    ['./plugins/with-android-release.cjs', {
      allowCleartext: process.env.AI_TWIN_ALLOW_CLEARTEXT === '1',
      localSigning: process.env.AI_TWIN_LOCAL_SIGNING === '1',
    }],
  ],
});
