// Generate multiple distinct routes from one snapshot of the contribution grid.
// Uses the pinned snk checkout at ../snk; its solver and renderer remain unchanged.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomInt } from "node:crypto";
import { getGithubUserContribution } from "../snk/packages/github-user-contribution/index.ts";
import { cellsToGrid } from "../snk/packages/generate-snake-animation/cellsToGrid.ts";
import { getBestRoute } from "../snk/packages/solver/getBestRoute.ts";
import { getPathToPose } from "../snk/packages/solver/getPathToPose.ts";
import { around4, type Point } from "../snk/packages/types/point.ts";
import { snake4 } from "../snk/packages/types/__fixtures__/snake.ts";
import { getHeadX, getHeadY, snakeEquals, type Snake } from "../snk/packages/types/snake.ts";
import { createSvg, type DrawOptions } from "../snk/packages/svg-creator/index.ts";

const palette = {
  "snake.svg": ["#f8f8f2", "#e7d9fa", "#bd93f9", "#8e69c6", "#6272a4"],
  "snake-dark.svg": ["#282a36", "#44475a", "#6272a4", "#bd93f9", "#8be9fd"],
};

function permutations<T>(values: T[]): T[][] {
  return values.length === 0 ? [[]] : values.flatMap((v, i) =>
    permutations(values.filter((_, j) => i !== j)).map(rest => [v, ...rest]));
}
function shuffled<T>(values: T[]): T[] {
  const result = values.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
type Rule = { selector: string; body: string };
function parseCss(css: string): Rule[] {
  const rules: Rule[] = [];
  let pos = 0;
  while (pos < css.length) {
    if (!css.slice(pos).trim()) break;
    const start = css.indexOf("{", pos);
    if (start < 0) throw new Error("Unterminated CSS selector");
    let depth = 1, end = start + 1;
    while (depth && end < css.length) {
      if (css[end] === "{") depth++;
      if (css[end] === "}") depth--;
      end++;
    }
    if (depth) throw new Error("Unterminated CSS rule");
    rules.push({ selector: css.slice(pos, start).trim(), body: css.slice(start + 1, end - 1) });
    pos = end;
  }
  return rules;
}
function pct(value: number) {
  return Number(value.toFixed(8)) + "%";
}
function getDuration(svg: string) {
  const values = Array.from(svg.matchAll(/animation:[^;{}]*?([0-9]+)ms/g), m => Number(m[1]));
  if (!values.length || values.some(v => v !== values[0] || v <= 0))
    throw new Error("Expected one positive source route duration");
  return values[0];
}
function extract(svg: string) {
  const match = svg.match(/^(<svg[^>]*>).*?<style>([\s\S]*?)<\/style>([\s\S]*)<\/svg>$/);
  if (!match) throw new Error("Unexpected upstream SVG layout");
  return { root: match[1], style: match[2], elements: match[3] };
}
function composeRoutes(svgs: string[]) {
  if (svgs.length < 2) throw new Error("At least two distinct routes are required");
  const source = svgs.map(extract);
  if (source.some(x => x.root !== source[0].root)) throw new Error("Inconsistent route dimensions");
  const durations = svgs.map(getDuration);
  const total = durations.reduce((a, b) => a + b, 0);
  const styles: string[] = [], groups: string[] = [];
  let elapsed = 0;
  for (const [i, s] of source.entries()) {
    const scope = "#route-" + i, prefix = "r" + i + "_";
    const start = elapsed / total * 100;
    elapsed += durations[i];
    const end = elapsed / total * 100;
    const mapTime = (t: number) => pct(start + (end - start) * t / 100);
    const rules = parseCss(s.style);
    const nameRules = new Map<string, Rule>();
    for (const rule of rules) {
      const match = rule.body.match(/animation-name:\s*([\w-]+)/);
      if (match && !rule.selector.startsWith("@")) nameRules.set(match[1], rule);
    }
    for (const rule of rules) {
      const km = rule.selector.match(/^@keyframes\s+([\w-]+)$/);
      if (km) {
        const name = km[1], frames = new Map<number, string>();
        for (const frame of parseCss(rule.body)) {
          for (const offset of frame.selector.split(",")) {
            const n = parseFloat(offset);
            if (!offset.trim().endsWith("%") || !Number.isFinite(n)) throw new Error("Bad keyframe");
            frames.set(Math.min(100, Math.max(0, n)), frame.body);
          }
        }
        // The upstream uses implicit endpoints interpolated from the underlying style.
        // Explicit endpoints at segment boundaries preserve the original playback.
        const base = nameRules.get(name)?.body ?? "";
        const prop = name.startsWith("c") ? "fill" : "transform";
        const baseValue = base.match(new RegExp("(?:^|;)" + prop + ":([^;]+)"))?.[1]
          ?? (name.startsWith("u") ? "scale(0,1)" : undefined);
        if (!baseValue && (!frames.has(0) || !frames.has(100))) throw new Error("Missing underlying style for " + name);
        if (!frames.has(0)) frames.set(0, prop + ":" + baseValue);
        if (!frames.has(100)) frames.set(100, prop + ":" + baseValue);
        const body = Array.from(frames.entries()).sort(([a],[b]) => a-b)
          .map(([t, body]) => mapTime(t) + "{" + body + "}").join("");
        styles.push("@keyframes " + prefix + name + "{" + body + "}");
      } else {
        if (rule.selector.startsWith("@")) throw new Error("Unexpected CSS at-rule");
        const selector = rule.selector.split(",").map(sel => sel.trim() === ":root" ? scope : scope + " " + sel.trim()).join(",");
        let body = rule.body.replace(/animation-name:\s*([\w-]+)/g, (_, name) => "animation-name:" + prefix + name);
        body = body.replace(/(animation:[^;{}]*?)[0-9]+ms/g, "$1" + total + "ms");
        styles.push(selector + "{" + body + "}");
      }
    }
    // Discrete visibility: one complete route at a time; no fades or overlapping paths.
    const visibility = new Map<number, number>();
    visibility.set(0, i === 0 ? 1 : 0);
    visibility.set(start, 1);
    visibility.set(end, 0);
    visibility.set(100, 0);
    styles.push(scope + "{opacity:" + (i === 0 ? 1 : 0) +
      ";animation:" + prefix + "visible " + total + "ms steps(1,end) infinite}");
    styles.push("@keyframes " + prefix + "visible{" + Array.from(visibility.entries())
      .sort(([a],[b])=>a-b).map(([t,opacity])=>pct(t)+"{opacity:"+opacity+"}").join("") + "}");
    groups.push('<g id="route-' + i + '">' + s.elements + '</g>');
  }
  return source[0].root + "<desc>Generated with Platane/snk; " + svgs.length +
    " distinct routes play in sequence.</desc><style>" + styles.join("") + "</style>" +
    groups.join("") + "</svg>";
}
async function main() {
  const fixture = process.env.SNK_CELLS_FIXTURE;
  let cells: { x:number; y:number; level:number }[];
  if (fixture) cells = JSON.parse(readFileSync(fixture, "utf8"));
  else {
    const user = process.env.GITHUB_REPOSITORY_OWNER, token = process.env.GITHUB_TOKEN;
    if (!user || !token) throw new Error("Missing GitHub user or token");
    cells = await getGithubUserContribution(user, {githubToken:token});
  }
  if (!cells.length) throw new Error("No contribution cells returned");
  const grid = cellsToGrid(cells);
  const needed = new Set(cells.filter(c => c.level > 0).map(c => c.x + "," + c.y));
  const neighbors = around4 as unknown as Point[];
  const original = neighbors.slice();
  const routes: Snake[][] = [];
  const signatures = new Set<string>();
  try {
    for (const order of shuffled(permutations(original))) {
      // The pinned solver reads around4 dynamically at every branching decision.
      neighbors.splice(0, original.length, ...order);
      const chain = getBestRoute(grid, snake4);
      const returnPath = getPathToPose(chain[chain.length-1], snake4);
      if (!returnPath) throw new Error("Could not return to start");
      chain.push(...returnPath);
      if (!snakeEquals(chain[0], chain[chain.length-1])) throw new Error("Route does not loop");
      const visited = new Set(chain.map(s => getHeadX(s) + "," + getHeadY(s)));
      if ([...needed].some(cell => !visited.has(cell))) throw new Error("Route missed a contribution");
      const signature = chain.map(s => Array.from(s).join(",")).join(";");
      if (signatures.has(signature)) continue;
      signatures.add(signature);
      routes.push(chain);
      console.log("Distinct route " + routes.length + ": " + chain.length + " steps");
      if (routes.length === 4) break;
    }
  } finally { neighbors.splice(0, neighbors.length, ...original); }
  if (routes.length < 2) {
    // Every route may be identical for a very sparse calendar; retain the valid native
    // animation instead of silently publishing duplicated paths disguised as variation.
    const fallback = routes[0];
    if (!fallback) throw new Error("No route generated");
    console.warn("Only one distinct route is possible with this grid and solver tie-breaks.");
  }
  const out = process.env.SNK_OUTPUT_DIR || "dist";
  mkdirSync(out, {recursive:true});
  for (const [file, dots] of Object.entries(palette)) {
    const draw = {colorDots:dots, colorEmpty:dots[0], colorDotBorder:"#1b1f230a",
      colorSnake:"#ff79c6", sizeCell:16, sizeDot:12, sizeDotBorderRadius:2} as unknown as DrawOptions;
    const svgs = routes.map(chain=>createSvg(grid, cells, chain, draw, {stepDurationMs:100}));
    if (fixture) svgs.forEach((svg,i)=>writeFileSync(join(out,"route-"+i+"-"+file),svg));
    writeFileSync(join(out,file),svgs.length>1 ? composeRoutes(svgs) : svgs[0]);
  }
  console.log("Generated " + routes.length + " distinct routes for both color schemes.");
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
