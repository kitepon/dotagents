import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "..", "..");

function expand(uname, full) {
  const env = { ...process.env };
  for (const name of ["MAKEFLAGS", "MFLAGS", "MAKELEVEL"]) delete env[name];
  const result = spawnSync("make", ["-n", "ci", `UNAME_S=${uname}`, `PRODUCT_CI_MACOS_FULL=${full}`], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

const FULL_ONLY = ["tests/install/onepassword.test.py", "tests/install/setup-linux-factory.sh", "--verify-cutover"];

test("Mac の ci は実在する macOS 固有の試験だけを流す", () => {
  const output = expand("Darwin", "");
  const paths = output.match(/tests\/\S+\.(?:sh|mjs)/gu) ?? [];
  const manifest = JSON.parse(readFileSync(resolve(ROOT, ".testgate-mac.json"), "utf8"));
  assert.ok(manifest.tests.length > 0);
  assert.deepEqual(paths.toSorted(), manifest.tests.toSorted());
  for (const path of paths) assert.ok(existsSync(resolve(ROOT, path)), path);
  for (const only of FULL_ONLY) assert.ok(!output.includes(only), only);
});

test("Linux・Windows・Mac の全件指定は全ゲートのまま", () => {
  for (const [uname, full] of [["Linux", ""], ["MINGW64_NT-10.0", "0"], ["Darwin", "1"]]) {
    const output = expand(uname, full);
    for (const only of FULL_ONLY) assert.ok(output.includes(only), `${uname}: ${only}`);
  }
});
