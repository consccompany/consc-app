import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const css = readFileSync(join(process.cwd(), "public/styles.css"), "utf8");

// On a 320px phone the passport for "Vansh — vee's Muse" drew its 300px badge past the
// right edge, and the passport for a Korean agent name drew the percent-encoded
// /api/next?agent=... checklist link out to about 440px.
describe("passport pages fit a narrow phone", () => {
  it("lets the badge image shrink to the panel width", () => {
    assert.match(css, /\.panel img\s*\{[^}]*max-width:\s*100%/);
    assert.match(css, /\.panel img\s*\{[^}]*height:\s*auto/);
  });

  it("lets the percent-encoded checklist link wrap", () => {
    assert.match(css, /\.passport-checklist\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});
