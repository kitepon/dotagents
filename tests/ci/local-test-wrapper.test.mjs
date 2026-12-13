import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const WRAPPER = resolve(import.meta.dirname, "..", "..", "scripts", "test.mjs");

test("npm test defaults to testgate --base origin/main with a quoted glob", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dotagents-test-wrapper-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = join(dir, "fake-testgate.mjs");
  await writeFile(fake, "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const env = { ...process.env, TESTGATE_BIN: fake };
  delete env.TESTGATE_FULL;
  delete env.TESTGATE_BASE;
  const result = spawnSync(process.execPath, [WRAPPER], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const argv = JSON.parse(result.stdout.trim().split("\n").pop());
  assert.deepEqual(argv.slice(0, 3), ["run", "--base", "origin/main"]);
  assert.equal(argv.at(-1), "tests/**/*.test.mjs");
});
