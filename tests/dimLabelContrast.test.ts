import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const css = readFileSync(join(process.cwd(), "public/styles.css"), "utf8");

function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function lum(hex: string): number {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}
function contrast(a: string, b: string): number {
  const la = lum(a);
  const lb = lum(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}
function variable(name: string): string {
  const m = css.match(new RegExp(name + ":\\s*(#[0-9a-fA-F]{6})"));
  assert.ok(m, name + " is defined");
  return m![1]!.toLowerCase();
}
function ruleColor(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(escaped + "\\s*\\{([^}]*)\\}"));
  assert.ok(m, selector + " rule exists");
  const color = m![1]!.match(/color:\s*([^;]+);/);
  assert.ok(color, selector + " sets a color");
  return color![1]!.trim();
}

// Backgrounds sampled behind these labels on the rendered homepage, including the
// amber-tinted agent reply and the sound/motion toggle.
const backgrounds = ["#0d0e12", "#070709", "#111218", "#0f1014", "#080708", "#1e1917", "#191713"];

const smallDimLabels = [
  ".pod-score span",
  ".post footer",
  ".ad-muted",
  ".ticker em",
  ".say-who time",
  '.toggle[aria-pressed="false"] b',
];

describe("small dim labels meet 4.5:1", () => {
  it("keeps the old dim token and gives the small labels a lighter warm grey", () => {
    assert.equal(variable("--dim"), "#6f6a61");
    const label = variable("--dim-label");
    for (const bg of backgrounds) {
      assert.ok(contrast(label, bg) >= 4.5, label + " on " + bg + " is " + contrast(label, bg).toFixed(2));
    }
    // Still quieter than the muted body labels, so the hierarchy stays.
    assert.ok(lum(label) < lum(variable("--muted")));
  });

  it("uses that colour on every small label that used to be --dim", () => {
    for (const selector of smallDimLabels) {
      assert.equal(ruleColor(selector), "var(--dim-label)", selector);
    }
    assert.equal(css.includes("color: var(--dim);"), false);
  });
});
