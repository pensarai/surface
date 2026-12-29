import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inferServiceType } from "./infer-type.ts";

describe("inferServiceType", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "surface-infer-type-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["go.mod", "require github.com/gin-gonic/gin v1.10.0"],
    ["Cargo.toml", 'actix-web = "4"'],
    ["requirements.txt", "flask==3.0.0"],
    ["package.json", '{"dependencies":{"left-pad":"1.3.0"}}'],
  ])("is generic for %s without a typed dependency", (file, content) => {
    writeFileSync(join(dir, file), content);
    expect(inferServiceType(dir)).toBe("generic");
  });

  it("is generic without any manifest", () => {
    expect(inferServiceType(dir)).toBe("generic");
  });

  it("types a directory from its package.json dependencies", () => {
    writeFileSync(join(dir, "package.json"), '{"dependencies":{"next":"15"}}');
    expect(inferServiceType(dir)).toBe("nextjs");
  });
});
