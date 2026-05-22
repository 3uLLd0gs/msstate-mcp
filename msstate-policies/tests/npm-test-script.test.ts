import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

describe("npm test script coverage", () => {
  test("includes tests/hr/*.test.ts (defect side-finding)", () => {
    const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
    const testScript: string = pkg.scripts?.test ?? "";
    assert.match(testScript, /tests\/hr\/\*\.test\.ts/,
      `package.json test script must include tests/hr/*.test.ts (got: ${testScript})`);
  });
});
