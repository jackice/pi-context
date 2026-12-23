import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchRpc } from './rpc-client.mjs';
import { isolatedEnv } from './isolated-env.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), 'pi-context-pack-'));
const resultPath = path.join(repo, 'docs/evidence/raw/h6-package.json');
rmSync(resultPath, { force: true });
for (const name of readdirSync(path.dirname(resultPath))) {
  if (name.startsWith('h6-roundtrip') && name !== 'h6-roundtrip-faults.json') rmSync(path.join(path.dirname(resultPath), name), { force: true });
}
try {
const packs = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', root], { cwd: repo, encoding: 'utf8' }));
const manifest = packs[0];
assert.ok(manifest.files.every(({ path: name }) => ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES'].includes(name) || name.startsWith('dist/')));
assert.ok(manifest.files.some(({ path: name }) => name === 'dist/index.js'));
const project = path.join(root, 'project'); mkdirSync(project);
writeFileSync(path.join(project, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
execFileSync('npm', ['install', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund', path.join(root, manifest.filename)], { cwd: project, encoding: 'utf8' });
const installed = path.join(project, 'node_modules/@jackice/pi-context');
assert.ok(existsSync(path.join(installed, 'dist/index.js')));
assert.ok(!existsSync(path.join(project, 'node_modules/@earendil-works')));
const agent = path.join(root, 'agent'); mkdirSync(agent);
const rpc = launchRpc(['--agent-dir', agent, '--session-dir', path.join(agent, 'sessions'), '--no-extensions', '--no-mcp', '-e', path.join(installed, 'dist/index.js'), '--no-tools', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--offline', '--mode', 'rpc'], { cwd: project, env: isolatedEnv(agent) });
try {
  const response = await rpc.request({ type: 'prompt', message: '/context' });
  assert.equal(response.success, true);
  assert.equal(response.data?.disposition, 'handled');
  assert.ok(!/Failed to load extension|Cannot find module|ERR_MODULE_NOT_FOUND/.test(rpc.stderr()), rpc.stderr());
} finally { await rpc.close(); }
execFileSync('python3', [path.join(repo, 'probes/h6-roundtrip.py')], {
  cwd: repo,
  env: { ...process.env, PI_CONTEXT_ENTRY: path.join(installed, 'dist/index.js'), PI_CONTEXT_PACKAGE_PROJECT: project, PI_CONTEXT_PACKAGE_TARBALL: path.join(root, manifest.filename) },
  stdio: 'inherit',
});
const roundtrip = JSON.parse(readFileSync(path.join(repo, 'docs/evidence/raw/h6-roundtrip-summary.json'), 'utf8'));
assert.equal(roundtrip.status, 'pass');
assert.equal(roundtrip.sameSession, true);
execFileSync('npm', ['uninstall', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund', '@jackice/pi-context'], { cwd: project, encoding: 'utf8' });
assert.ok(!existsSync(installed));
const result = { status: 'pass', files: manifest.files, unpackedSize: manifest.unpackedSize, shasum: manifest.shasum, integrity: manifest.integrity, install: 'clean isolated npm install --legacy-peer-deps; host supplied externally', command: 'node probes/h6-package.mjs', remainingModules: readdirSync(path.join(project, 'node_modules')).filter((name) => !name.startsWith('.')), restoreBeforeRemoval: roundtrip, packageFields: JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')) };
writeFileSync(resultPath, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ status: result.status, files: manifest.files.map((file) => file.path), unpackedSize: manifest.unpackedSize }));
} catch (error) {
  const roundtripPath = path.join(repo, 'docs/evidence/raw/h6-roundtrip-summary.json');
  let previous = null;
  try { if (existsSync(roundtripPath)) previous = JSON.parse(readFileSync(roundtripPath, 'utf8')); } catch {}
  writeFileSync(roundtripPath, JSON.stringify({
    status: 'fail',
    scope: 'whole installed-package acceptance, including final uninstall',
    error: error instanceof Error ? error.message : 'package_probe_failed',
    cleanup: previous?.cleanup,
    priorStepResults: previous,
  }, null, 2));
  writeFileSync(resultPath, JSON.stringify({ status: 'fail', command: 'node probes/h6-package.mjs', error: error instanceof Error ? error.message : 'package_probe_failed' }, null, 2));
  throw error;
} finally {
  rmSync(root, { recursive: true, force: true });
}
