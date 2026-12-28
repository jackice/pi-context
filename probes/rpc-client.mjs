import { spawn } from 'node:child_process';

export function launchRpc(args, options) {
  const child = spawn(process.env.PI_BIN ?? 'pi', args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  const records = [];
  const pending = new Map();
  let buffer = '';
  let stderr = '';
  let sequence = 0;
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const i = buffer.indexOf('\n'); if (i < 0) break;
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      records.push(record);
      const request = pending.get(record.id);
      if (record.type === 'response' && request) { pending.delete(record.id); clearTimeout(request.timer); request.resolve(record); }
    }
  });
  const fail = (error) => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); } pending.clear(); };
  child.on('error', fail);
  child.on('exit', (code) => fail(new Error(`Pi exited ${code}: ${stderr}`)));
  return {
    records,
    stderr: () => stderr,
    request: (command) => new Promise((resolve, reject) => {
      const id = `probe-${++sequence}`;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC timeout: ${command.type}`)); }, 5000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
    }),
    close: () => new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
      child.once('exit', resolve);
      child.kill('SIGTERM');
    }),
  };
}
