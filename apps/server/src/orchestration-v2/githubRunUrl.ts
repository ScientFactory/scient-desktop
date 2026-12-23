/** A run id follows reruns. Ignore the optional job link and GitHub's view parameters. */
export function parseRunUrl(input: string) {
  const match =
    /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\/runs\/(\d+)(?:\/(?:job|attempts)\/\d+)?\/?(?:[?#].*)?$/i.exec(
      input.trim(),
    );
  if (!match || /\/\.{1,2}$/.test(match[1]!)) return null;
  const runId = Number(match[2]);
  if (!Number.isSafeInteger(runId) || runId < 1) return null;
  const repository = match[1]!.toLowerCase();
  return { repository, runId, url: `https://github.com/${repository}/actions/runs/${runId}` };
}
