import { readFileSync } from "fs";
import { join } from "path";
import type { ServiceType } from "../types.ts";

/**
 * Dep name → ServiceType mapping. Checked against package.json content.
 * Order matters: first match wins.
 */
const PKG_DEP_TO_TYPE: [string, ServiceType][] = [
  ["next", "nextjs"],
  ["express", "express"],
  ["@hono/node-server", "express"],
  ["hono", "express"],
  ["fastify", "express"],
  ["koa", "express"],
];

/**
 * Infer a ServiceType from the package.json in a directory.
 *
 * Falls back to "generic" if no known framework dep is found.
 *
 * This is the single canonical implementation — used by workspace,
 * compose, and directory detectors.
 */
export function inferServiceType(absDir: string): ServiceType {
  // Check package.json deps
  try {
    const content = readFileSync(join(absDir, "package.json"), "utf-8");
    const lower = content.toLowerCase();
    for (const [dep, type] of PKG_DEP_TO_TYPE) {
      if (lower.includes(`"${dep}"`)) return type;
    }
  } catch {
    /* no package.json */
  }

  return "generic";
}

/**
 * Strip npm org scope from a package name for display.
 * "@pensar/console" → "console", "express" → "express"
 */
export function stripOrgScope(name: string): string {
  if (name.startsWith("@") && name.includes("/")) {
    return name.split("/").pop()!;
  }
  return name;
}
