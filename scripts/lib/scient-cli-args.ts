// The required-flag reader shared by Scient's release CLI scripts. The managed-runtime catalog
// scripts keep their own `argument`: the runtime update workflow pins every file they load.

export function requiredValue(args: ReadonlyArray<string>, flag: string): string {
  const index = args.indexOf(flag);
  const value = index >= 0 ? args[index + 1]?.trim() : undefined;
  if (!value) throw new Error(`${flag} is required.`);
  return value;
}
