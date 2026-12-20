const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const targets = {
  arm64: 'arm64-apple-macos11.0',
  x64: 'x86_64-apple-macos10.15',
};

async function buildHelpers(arch, optional = false) {
  const target = targets[arch];
  if (!target) throw new Error(`Unsupported macOS helper architecture: ${arch}`);

  const outputDir = path.join(root, 'dist', 'native', arch);
  fs.mkdirSync(outputDir, { recursive: true });
  const openssl = process.env.OPENSSL_PREFIX || (arch === 'arm64' ? '/opt/homebrew' : '/usr/local') + '/opt/openssl@3';
  const crypto = path.join(openssl, 'lib/libcrypto.a');
  if (fs.existsSync(crypto)) {
    const platform = arch === 'arm64' ? 'arm64-apple-macos' : 'x86_64-apple-macos';
    const cryptoTarget = platform + (process.env.MACOSX_DEPLOYMENT_TARGET || '');
    await compile('chameleon', cryptoTarget, outputDir, path.join(openssl, 'include'), [crypto]);
    fs.copyFileSync(path.join(openssl, 'LICENSE.txt'), path.join(outputDir, 'OpenSSL-LICENSE.txt'));
  } else {
    const message = 'Chameleon needs OpenSSL 3. Run brew install openssl@3 or set OPENSSL_PREFIX.';
    if (!optional) throw new Error(message);
    console.warn(message);
  }

  const includeDirs = process.env.OPENCONNECT_INCLUDE_DIR
    ? [process.env.OPENCONNECT_INCLUDE_DIR]
    : [
        '/opt/homebrew/opt/openconnect/include',
        '/usr/local/opt/openconnect/include',
        path.join(os.homedir(), '.local', 'openconnect', 'include'),
      ];
  const includeDir = includeDirs.find((dir) => fs.existsSync(path.join(dir, 'openconnect.h')));
  if (!includeDir) {
    const message = 'AnyConnect helper needs openconnect.h. Install OpenConnect with brew install openconnect or set OPENCONNECT_INCLUDE_DIR to the directory containing openconnect.h.';
    if (optional) {
      console.warn(message);
      return;
    }
    throw new Error(message);
  }

  await compile('anyconnect-auth', target, outputDir, includeDir);
}

async function compile(name, target, outputDir, includeDir, libraries = []) {
  const compiler = spawn('/usr/bin/clang', [
    '-target', target,
    '-O2', '-Wall', '-Wextra',
    '-I', includeDir,
    path.join(__dirname, name + '.c'), ...libraries,
    '-o', path.join(outputDir, name),
  ], { stdio: 'inherit' });
  await new Promise((resolve, reject) => {
    compiler.once('error', reject);
    compiler.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${name} build failed for ${target} (${signal || code}).`));
    });
  });
}

module.exports = function beforePack({ arch, electronPlatformName }) {
  if (electronPlatformName !== 'darwin' && electronPlatformName !== 'mas') return;
  const { Arch } = require('electron-builder');
  return buildHelpers(Arch[arch]);
};

if (require.main === module && process.platform === 'darwin') {
  buildHelpers(process.arch, true).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
