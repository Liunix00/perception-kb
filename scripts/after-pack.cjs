// electron-builder 的 afterPack 钩子（见 electron-builder.yml）。
//
// macOS：没有配置签名证书时，给 .app 做一次临时（ad-hoc）签名。
// electron-builder 找不到证书会直接跳过签名，Apple Silicon 上这样得到的应用只带链接器签名，
// 签名校验不通过，也不保证能启动。这里补一次 codesign --sign -；
// 之后若配置了正式证书，electron-builder 会在此基础上重新签名，不受影响。
const { execFileSync } = require('node:child_process');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK || process.env.CSC_NAME) return; // 有证书：交给 electron-builder
  const appPath = context.appOutDir + '/' + context.packager.appInfo.productFilename + '.app';
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
