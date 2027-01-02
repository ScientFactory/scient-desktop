export function gainsBlankLine(text: string, before = ""): boolean {
  const count = (value: string) => value.match(/\n[\t ]*(?=\r?\n)/gu)?.length ?? 0;
  return count(text) > count(before);
}
