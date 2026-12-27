/**
 * SCIENT-OWNED: an environment as its named variables are read. Windows ignores the case of a name,
 * but a copy of its environment is a plain object that does not, so there every name is in upper
 * case. Of two spellings the first in sort order counts, as for a child process.
 */
export const readableEnvironment = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv => {
  if (platform !== "win32") return { ...env };
  const named = new Map<string, string>();
  for (const name of Object.keys(env).toSorted()) {
    const value = env[name];
    // `exemptLoopbackFromProxy` joins the lists of every spelling.
    const read = name.toUpperCase() === "NO_PROXY" ? name : name.toUpperCase();
    if (value !== undefined && !named.has(read)) named.set(read, value);
  }
  return Object.fromEntries(named);
};
