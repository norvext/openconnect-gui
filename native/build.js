const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const targets = {
  arm64: 'arm64-apple-macos11.0',
  x64: 'x86_64-apple-macos10.15',
};

async function buildHelper(arch, optional = false) {
  const target = targets[arch];
  if (!target) throw new Error(`Unsupported macOS AnyConnect helper architecture: ${arch}`);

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

  const outputDir = path.join(root, 'dist', 'native', arch);
  fs.mkdirSync(outputDir, { recursive: true });
  const compiler = spawn('/usr/bin/clang', [
    '-target', target,
    '-O2', '-Wall', '-Wextra',
    '-I', includeDir,
    path.join(__dirname, 'anyconnect-auth.c'),
    '-o', path.join(outputDir, 'anyconnect-auth'),
  ], { stdio: 'inherit' });
  await new Promise((resolve, reject) => {
    compiler.once('error', reject);
    compiler.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`AnyConnect helper build failed for ${arch} (${signal || code}).`));
    });
  });
}

module.exports = function beforePack({ arch, electronPlatformName }) {
  if (electronPlatformName !== 'darwin' && electronPlatformName !== 'mas') return;
  const { Arch } = require('electron-builder');
  return buildHelper(Arch[arch]);
};

if (require.main === module && process.platform === 'darwin') {
  buildHelper(process.arch, true).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
