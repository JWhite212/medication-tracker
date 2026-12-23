// Every server file that writes `medications.inventoryCount` either ends a
// "pause until restocked" itself (`resumeIfRestocked`) or is listed here with
// the reason it cannot raise the count on an existing medication.
//
// The dashboard and the sweep would survive a writer that forgot, because
// they read the count as well as the flag (`isPausedForStock`). What a
// forgotten writer leaves behind is a set `pausedAt` on a medication with
// stock, and the next time it runs out it is paused again with nobody asking.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = "src/lib/server";

/**
 * Writers that need no `resumeIfRestocked`, and why. Two-way: an entry that
 * no longer writes the count fails as loudly as a new writer.
 */
const EXEMPT: Record<string, string> = {
  // Inserts new medications only. The column is not in a backup, so every
  // imported medication starts with `pausedAt` NULL.
  "src/lib/server/import/apply.ts": "insert only",
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** A drizzle write to the medications table. */
const WRITES_MEDICATIONS = /\.(?:update|insert)\(medications\)/;
/**
 * An object-literal assignment, which is how such a write sets the count. A
 * select's projection (`inventoryCount: medications.inventoryCount`) reads it
 * and is not one, and neither is a type (`inventoryCount: number | null`).
 */
const SETS_COUNT = /\binventoryCount:\s(?!medications\.inventoryCount\b|number\b)/;

/**
 * Both in one file. Coarse on purpose: a file that writes the table and
 * assigns the count is a file worth a human's look, and the first test below
 * pins exactly which files that is today.
 */
function writesCount(source: string): boolean {
  return WRITES_MEDICATIONS.test(source) && SETS_COUNT.test(source);
}

describe("writers of medications.inventoryCount", () => {
  const writers = files(ROOT)
    .filter((path) => !path.endsWith("db/schema.ts"))
    .filter((path) => writesCount(readFileSync(path, "utf8")))
    .sort();

  it("finds the writers it is meant to hold", () => {
    // A scan that matched nothing would pass every assertion below.
    expect(writers).toEqual(
      [
        "src/lib/server/doses.ts",
        "src/lib/server/import/apply.ts",
        "src/lib/server/inventory-events.ts",
        "src/lib/server/medications.ts",
      ].sort(),
    );
  });

  it("each one calls resumeIfRestocked, or is exempt with a reason", () => {
    const missing = writers.filter(
      (path) => !(path in EXEMPT) && !/\bresumeIfRestocked\(/.test(readFileSync(path, "utf8")),
    );
    expect(missing).toEqual([]);
  });

  it("has no stale exemption", () => {
    expect(Object.keys(EXEMPT).filter((path) => !writers.includes(path))).toEqual([]);
    // An exempt file that starts resuming no longer needs its exemption.
    expect(
      Object.keys(EXEMPT).filter((path) =>
        /\bresumeIfRestocked\(/.test(readFileSync(path, "utf8")),
      ),
    ).toEqual([]);
  });
});
