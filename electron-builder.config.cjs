/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'app.lizhi.pro',
  productName: '荔枝Pro',
  // 安装包文件名只用 ASCII，避免 CI 与下载链接里的中文编码问题
  artifactName: 'LycheePro-${version}-${os}-${arch}.${ext}',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['out/**/*', 'package.json'],
  npmRebuild: false,
  asar: true,
  mac: {
    category: 'public.app-category.productivity',
    icon: 'build/icon.png',
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] }
    ],
    // 未签名构建；有 Apple 开发者证书时删掉 identity: null 并配置 CSC_LINK / APPLE_ID 等环境变量
    identity: null,
    hardenedRuntime: false,
    gatekeeperAssess: false
  },
  dmg: { title: '荔枝Pro ${version}' },
  win: {
    icon: 'build/icon.png',
    target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }]
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    shortcutName: '荔枝Pro'
  },
  portable: { artifactName: 'LycheePro-${version}-win-portable.${ext}' },
  publish: null
}
