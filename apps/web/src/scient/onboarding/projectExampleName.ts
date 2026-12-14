// A hint for the empty field only. Never derive it from a chosen folder or a remote path.
export function projectExampleName(localProjectsRoot: string | undefined) {
  const account = localProjectsRoot
    ?.replaceAll("\\", "/")
    .match(/^(?:\/Users|\/home|[A-Z]:\/Users)\/(\p{L}{2,15})\/Scient Projects$/iu)?.[1];
  if (
    !account ||
    /^(?:admin|administrator|default|guest|local|owner|public|root|shared|student|test|user|username|work)$/i.test(
      account,
    )
  )
    return null;
  return account.charAt(0).toUpperCase() + account.slice(1);
}
