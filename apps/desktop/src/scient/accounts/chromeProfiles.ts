import { ChromeConnection, queryChromeRelays } from "@t3tools/shared/scientChromeRelay";

const validId = /^chrome-[0-9a-f]{32}$/;

async function connectedProfiles(directories: readonly string[], signal: AbortSignal) {
  return queryChromeRelays(signal, directories, async (connection, port) => {
    const { profiles } = await connection.call("Scient.profiles");
    if (!Array.isArray(profiles)) return [];
    return profiles.flatMap((row: unknown) => {
      if (!row || typeof row !== "object" || !("id" in row) || !("name" in row)) return [];
      const { id, name } = row;
      if (typeof id !== "string" || !validId.test(id)) return [];
      if (name !== null && (typeof name !== "string" || !name.trim() || name.length > 48))
        return [];
      const profileId = "profileId" in row ? row.profileId : undefined;
      if (profileId !== undefined && (typeof profileId !== "string" || !validId.test(profileId)))
        return [];
      return [{ id, name, port, ...(name && profileId ? { profileId } : {}) }];
    });
  });
}

export async function chromeProfiles(directories: readonly string[], signal: AbortSignal) {
  const rows = await connectedProfiles(directories, signal);
  return [
    ...new Map(rows.map(({ port: _port, ...profile }) => [profile.id, profile])).values(),
  ].sort((a, b) => a.id.localeCompare(b.id));
}

// The renderer can only select a current relay-issued handle. Chrome owns the grant.
export async function openChromeSettings(
  directories: readonly string[],
  id: string,
  signal: AbortSignal,
) {
  if (!validId.test(id)) return false;
  const rows = await connectedProfiles(directories, signal);
  const match = rows.find((row) => row.id === id);
  if (!match) return false;
  const connection = new ChromeConnection(
    match.port,
    AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    () => {},
  );
  try {
    return (await connection.call("Scient.options", { id })).opened === true;
  } catch {
    return false;
  } finally {
    connection.close();
  }
}
