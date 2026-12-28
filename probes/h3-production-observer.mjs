import { appendFileSync } from 'node:fs';

// Evidence only: never registers/replaces production tools or context commands,
// never changes a boundary, and never reads/writes the session JSONL directly.
export default function productionObserver(pi) {
  const log = (kind, data) => appendFileSync(process.env.H3_PRODUCTION_EVENTS, JSON.stringify({ kind, data }) + '\n');
  const inspect = (ctx) => ({ sessionId: ctx.sessionManager.getSessionId(), leafId: ctx.sessionManager.getLeafId(), branch: ctx.sessionManager.getBranch(), projection: ctx.sessionManager.buildSessionProjection() });
  pi.on('session_start', (_event, ctx) => log('loaded', { mode: ctx.mode, hasUI: ctx.hasUI, tools: pi.getAllTools(), home: process.env.HOME, agentDir: process.env.PI_CODING_AGENT_DIR, credentialKeys: Object.keys(process.env).filter((key) => /TOKEN|API_KEY|SECRET|PASSWORD/.test(key)) }));
  pi.on('tool_result', (event) => log('tool_result', event));
  pi.on('agent_settled', (_event, ctx) => log('settled', inspect(ctx)));
  pi.registerCommand('h3-production-inspect', { description: 'Capture public production session evidence', handler: async (_args, ctx) => log('inspect', inspect(ctx)) });
  pi.registerCommand('h3-production-branch', { description: 'Navigate before the original using the public host API', handler: async (_args, ctx) => {
    const target = ctx.sessionManager.getBranch().find((entry) => entry.type === 'message' && entry.message.role === 'user');
    if (!target) throw new Error('missing_branch_root');
    const result = await ctx.navigateTree(target.id, { summarize: false });
    log('branch_changed', { result, ...inspect(ctx) });
  } });
}
