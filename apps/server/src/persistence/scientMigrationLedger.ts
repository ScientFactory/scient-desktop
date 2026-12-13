/** Why this build must refuse a recorded ledger, or undefined when it can run. Rejects
 * incompatible shipped names, ordering, and missing steps; tolerates intentionally retired ids.
 * The service preflight runs the same check on the history it reads. */
export function scientMigrationLedgerProblem(
  rows: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  migrationEntries: ReadonlyArray<readonly [number, string]>,
): string | undefined {
  if (rows.length === 0) return undefined;

  const latest = migrationEntries[migrationEntries.length - 1]!;
  let previousRecordedId = 0;
  for (const row of rows.toSorted((a, b) => a.id - b.id)) {
    if (row.id <= previousRecordedId) {
      return (
        `Migration ledger is not in increasing id order: ${row.id} ("${row.name}") ` +
        `follows ${previousRecordedId}. The ledger was modified; refusing to continue.`
      );
    }
    if (row.id > latest[0]) {
      return (
        `Migration ledger records ${row.id} ("${row.name}"), beyond the latest known ` +
        `${latest[0]} ("${latest[1]}"). The database was migrated by a newer or different ` +
        `build; refusing to run this build's migrations against it.`
      );
    }
    // Find the deciding missing step before checking the recorded name.
    let expectedName: string | undefined;
    for (const [id, name] of migrationEntries) {
      if (id === row.id) {
        expectedName = name;
        break;
      }
      if (id > previousRecordedId && id < row.id) {
        return (
          `Migration ledger skips ${id} ("${name}"), which this build defines, between recorded ` +
          `${previousRecordedId} and ${row.id}. That migration would never run; ` +
          `refusing to continue.`
        );
      }
    }
    previousRecordedId = row.id;
    // Retired ids are tolerated: an older build recorded them and this build
    // intentionally no longer defines them.
    if (expectedName === undefined) continue;
    if (row.name !== expectedName) {
      return (
        `Migration ledger records ${row.id} as "${row.name}" but this build names it ` +
        `"${expectedName}". The ledger was written by a different build; this build's migration ` +
        `at that id would be silently skipped, so refusing to continue.`
      );
    }
  }
  return undefined;
}
