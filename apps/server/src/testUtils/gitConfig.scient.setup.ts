// Keep repeated evaluations of upstream gitConfig.setup.ts bounded when a worker reuses its process (isolate: false).
const entries: ReadonlyArray<readonly [key: string, value: string]> = [
  ["core.autocrlf", "false"],
  ["core.filemode", "false"],
  ["core.longpaths", "true"],
  ["commit.gpgsign", "false"],
  ["tag.gpgsign", "false"],
  ["init.defaultBranch", "main"],
];

const matchesBlockAt = (start: number): boolean =>
  entries.every(
    ([key, value], index) =>
      process.env[`GIT_CONFIG_KEY_${start + index}`] === key &&
      process.env[`GIT_CONFIG_VALUE_${start + index}`] === value,
  );

let count = Number(process.env.GIT_CONFIG_COUNT ?? "0");
while (
  Number.isInteger(count) &&
  count >= entries.length * 2 &&
  matchesBlockAt(count - entries.length) &&
  matchesBlockAt(count - entries.length * 2)
) {
  const trimmed = count - entries.length;
  for (let index = trimmed; index < count; index += 1) {
    delete process.env[`GIT_CONFIG_KEY_${index}`];
    delete process.env[`GIT_CONFIG_VALUE_${index}`];
  }
  count = trimmed;
  process.env.GIT_CONFIG_COUNT = String(count);
}
