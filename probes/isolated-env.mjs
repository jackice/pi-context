export function isolatedEnv(agentDir, extra = {}) {
  const env = { HOME: agentDir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1' };
  for (const key of ['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'SYSTEMROOT']) if (process.env[key]) env[key] = process.env[key];
  return { ...env, ...extra };
}
