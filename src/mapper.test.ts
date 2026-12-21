import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { map } from "./index.ts";

it("resolves services from the route file or the SST handler package", () => {
  const root = mkdtempSync(join(tmpdir(), "surface-services-"));
  try {
    mkdirSync(join(root, "infra"));
    mkdirSync(join(root, "packages/api"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"workspaces":["packages/*"]}');
    writeFileSync(join(root, "packages/api/package.json"), '{"name":"api"}');
    writeFileSync(join(root, "sst.config.ts"), "");
    writeFileSync(
      join(root, "infra/routes.ts"),
      'api.route("GET /sst", { handler: "packages/api/handler.get" })',
    );
    writeFileSync(
      join(root, "packages/api/handler.ts"),
      'app.get("/express", get)',
    );

    const express = map(root, { frameworkOverride: "express" });
    expect(express.endpoints.all).toContainEqual(
      expect.objectContaining({ path: "/express", service: "api" }),
    );

    const sst = map(root, { frameworkOverride: "sst" });
    expect(sst.endpoints.all).toContainEqual(
      expect.objectContaining({ path: "/sst", service: "api" }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
