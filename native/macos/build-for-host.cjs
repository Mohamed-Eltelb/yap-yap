const path = require('node:path');
const { spawnSync } = require('node:child_process');

/** npm's normal dev and packaging commands stay portable; only Macs compile this helper. */
function buildForHost(platform = process.platform, arch = process.arch, run = spawnSync) {
  if (platform !== 'darwin') return 0;
  if (arch !== 'arm64') {
    throw new Error('The macOS build requires an Apple silicon Mac and arm64 Node.js.');
  }
  const result = run('sh', [path.join(__dirname, 'build.sh')], { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (require.main === module) {
  try {
    process.exitCode = buildForHost();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { buildForHost };
