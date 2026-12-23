import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchRpc } from './rpc-client.mjs';
import { isolatedEnv } from './isolated-env.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'pi-context-h5-preflight-')));
const agent = path.join(root, 'agent');
mkdirSync(agent);
const source = 'const evidence = "complete native read";\n'.repeat(600);
writeFileSync(path.join(root, 'source.ts'), source);
const requests = [];
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body));
  const n = requests.length;
  const reading = n <= 2;
  const delta = reading
    ? { role: 'assistant', tool_calls: [{ index: 0, id: `read-${n}`, type: 'function', function: { name: 'read', arguments: '{"path":"source.ts"}' } }] }
    : { role: 'assistant', content: n <= 4 ? 'Early completed execution.' : 'Evidence-preserving completed execution. '.repeat(700) };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [d, reason] of [[delta, null], [{}, reading ? 'tool_calls' : 'stop']]) {
    res.write(`data: ${JSON.stringify({ id: 'preflight', object: 'chat.completion.chunk', created: 1, model: 'preflight', choices: [{ index: 0, delta: d, finish_reason: reason }] })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ id: 'preflight', object: 'chat.completion.chunk', created: 1, model: 'preflight', choices: [], usage: { prompt_tokens: 80000, completion_tokens: 1, total_tokens: 80001 } })}\n\n`);
  res.end('data: [DONE]\n\n');
});
let rpc;
let failure;
let report;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  writeFileSync(path.join(agent, 'models.json'), JSON.stringify({ providers: { preflight: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture', models: [{ id: 'preflight', name: 'local fixture', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 100000 }] } } }));
  writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ compaction: { enabled: false }, retry: { enabled: false } }));
  rpc = launchRpc(['--agent-dir', agent, '--session-dir', path.join(agent, 'sessions'), '--no-extensions', '--no-mcp', '-e', path.join(repo, 'dist/index.js'), '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--offline', '--tools', 'read', '--model', 'preflight/preflight', '--thinking', 'off', '--mode', 'rpc'], { cwd: root, env: isolatedEnv(agent) });
  const prompt = async message => {
    const before = rpc.records.filter(record => record.type === 'agent_settled').length;
    assert.equal((await rpc.request({ type: 'prompt', message })).success, true);
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = () => {
        if (rpc.records.filter(record => record.type === 'agent_settled').length > before) return resolve();
        if (Date.now() >= deadline) return reject(new Error('settle timeout'));
        setTimeout(check, 5);
      };
      check();
    });
  };
  assert.equal((await rpc.request({ type: 'prompt', message: '/context auto' })).success, true);
  assert.equal(requests.length, 0, 'mode activation must not call provider');
  await prompt('Read the synthetic source twice.');
  assert.equal((await rpc.request({ type: 'prompt', message: '/context' })).success, true);
  await prompt('Complete the early protected boundary.');
  const early = (await rpc.request({ type: 'get_entries' })).data.entries;
  assert.equal(early.filter(entry => entry.type === 'context_edit').length, 0);
  assert.equal(early.filter(entry => entry.customType === 'pi-context.intent.v1' && entry.data.kind === 'manual').length, 0);
  for (let i = 0; i < 4; i++) await prompt('Continue synthetic completed execution evidence.');
  const beforeLate = requests.length;
  assert.equal((await rpc.request({ type: 'prompt', message: '/context' })).success, true);
  assert.equal(requests.length, beforeLate, 'idle scheduling must not call provider');
  await prompt('Complete the delayed safe boundary.');
  const entries = (await rpc.request({ type: 'get_entries' })).data.entries;
  const edits = entries.filter(entry => entry.type === 'context_edit');
  assert.equal(edits.length, 1);
  const prepares = entries.filter(entry => entry.customType === 'pi-context.prepare.v1');
  assert.equal(prepares.length, 1);
  assert.match(prepares[0].data.requestId, /^auto:/);
  const originals = entries.filter(entry => entry.type === 'message' && entry.message.role === 'toolResult');
  assert.equal(originals.length, 2);
  assert.ok(originals.every(entry => entry.message.content[0].text === source));
  await prompt('Inspect the next serialized request.');
  const tools = requests.at(-1).messages.filter(message => message.role === 'tool');
  assert.equal(tools.length, 2);
  assert.match(tools[0].content, /pi-context: duplicate read reduced/);
  assert.equal(tools[0].content.includes(source), false);
  assert.equal(tools[1].content, source);
  assert.ok(Buffer.byteLength(tools[0].content) < Buffer.byteLength(source));
  assert.equal(requests.length, 10);
  report = { status: 'pass', scope: 'controlled-local-positive-preflight-not-task-benefit', remoteRequests: 0, localRequests: requests.length, protectionConfigOverridden: false, earlyEdits: 0, delayedEdits: 1, originalBytes: Buffer.byteLength(source), replacementBytes: Buffer.byteLength(tools[0].content), originalUnchanged: true, completeAnchorVisible: true };
} catch (error) {
  failure = error;
  report = { status: 'fail', reason: error.message, remoteRequests: 0, localRequests: requests.length };
} finally {
  try {
    await rpc?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  } catch (error) {
    failure ??= error;
    report.status = 'fail';
    report.cleanupError = error.message;
  }
  writeFileSync(path.join(repo, 'docs/evidence/raw/auto-release-preflight.json'), JSON.stringify({ report, requests, records: rpc?.records, stderr: rpc?.stderr() }, null, 2));
}
console.log(JSON.stringify(report));
if (failure) throw failure;
