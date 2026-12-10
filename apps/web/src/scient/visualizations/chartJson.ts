import { msg } from "gt-react";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";

import type { MessageResolver } from "~/i18n/messages";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sourceLocation(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset; index += 1) {
    if (source.charCodeAt(index) === 10) {
      line += 1;
      lineStart = index + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

function parseErrorMessage(source: string, error: ParseError, resolve: MessageResolver): string {
  const location = sourceLocation(source, error.offset);
  const reason = printParseErrorCode(error.error).replace(/([a-z])([A-Z])/g, "$1 $2");
  return resolve(
    msg`Invalid JSON at line ${{ line: location.line }}, column ${{ column: location.column }}: ${{ reason }}.`,
  );
}

/** Chart source JSON, which may have comments and trailing commas; the first syntax error throws. */
export function parseChartJson(source: string, resolve: MessageResolver): unknown {
  const errors: ParseError[] = [];
  const parsed: unknown = parse(source, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  const firstError = errors[0];
  if (firstError != null) throw new Error(parseErrorMessage(source, firstError, resolve));
  return parsed;
}
