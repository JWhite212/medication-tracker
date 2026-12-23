import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

const require = createRequire(import.meta.url);
const APP_CSS = fileURLToPath(new URL("../../../src/app.css", import.meta.url));

/**
 * The whole stylesheet Tailwind builds from the real src/app.css for these
 * candidates: the utilities they generate plus app.css's own unlayered rules,
 * such as the data-density="compact" overrides.
 */
export async function compiledCss(candidates: string[]): Promise<string> {
  const compiler = await compile(readFileSync(APP_CSS, "utf8"), {
    base: dirname(APP_CSS),
    loadStylesheet: async (id: string) => {
      if (id !== "tailwindcss") throw new Error(`unexpected @import ${id}`);
      const path = require.resolve("tailwindcss/index.css");
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(candidates);
}

/**
 * Compile a class name against the real src/app.css and return the rule
 * Tailwind generates for it, or null if it generates none. Reading the
 * compiled CSS rather than the class string is the point: an arbitrary
 * variant with a typo is still a perfectly good class name, it just produces
 * no CSS, and a test of the string would pass while the controls never hid.
 *
 * Tailwind 4.3 emits flat CSS: a variant becomes part of the selector
 * (`.x:hover {`) or an at-rule around it, where 4.2 nested both inside the
 * class. So the result includes every at-rule that encloses the rule, such as
 * `@media (hover: hover) {`, and a test can still ask what a class depends on.
 */
export async function compiledRule(candidate: string): Promise<string | null> {
  const css = await compiledCss([candidate]);
  const className = "." + candidate.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
  const layer = css.indexOf("@layer utilities {");
  if (layer === -1) return null;

  // Preludes of the blocks open at the current position, outermost first. The
  // first entry is the utilities layer itself, which is left out of the result.
  const open: string[] = [];
  let preludeStart = layer;
  for (let i = layer; i < css.length; i++) {
    if (css[i] === ";") {
      preludeStart = i + 1;
    } else if (css[i] === "{") {
      const prelude = css.slice(preludeStart, i).trim();
      if (!prelude.startsWith("@") && selects(prelude, className)) {
        const body = css.slice(i, css.indexOf("}", i) + 1);
        return [...open.slice(1).map((p) => `${p} {`), `${prelude} ${body}`].join("\n");
      }
      open.push(prelude);
      preludeStart = i + 1;
    } else if (css[i] === "}") {
      open.pop();
      preludeStart = i + 1;
      if (open.length === 0) return null;
    }
  }
  return null;
}

/** Whether a selector names this class, and not a longer one it is a prefix of. */
function selects(selector: string, className: string): boolean {
  for (let at = selector.indexOf(className); at !== -1; at = selector.indexOf(className, at + 1)) {
    if (!/[\w\\-]/.test(selector[at + className.length] ?? "")) return true;
  }
  return false;
}
