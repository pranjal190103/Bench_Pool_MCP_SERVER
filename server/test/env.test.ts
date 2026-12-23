import assert from "node:assert/strict";
import { test } from "node:test";

const { readEnvFile } = await import("../src/config.js");

test(".env lines are read whatever the spacing, line endings and comments", () => {
  assert.deepEqual(readEnvFile('\uFEFFKEY=abc\r\n \n\n# note\nTO=a@b.test\nEMPTY=\nQUOTED="x # y"\nSP = v  # comment\nexport E=1\nnot a setting'), {
    KEY: "abc", TO: "a@b.test", EMPTY: "", QUOTED: "x # y", SP: "v", E: "1",
  });
});
