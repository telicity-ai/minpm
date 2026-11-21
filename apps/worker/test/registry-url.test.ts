import { describe, expect, it } from "vitest";
import { resolveRegistryBase, stripBasePath } from "../src/registry-url.ts";

const request = new URL("https://minpm-registry.example.workers.dev/@acme%2fui");

describe("resolveRegistryBase", () => {
  it("an empty REGISTRY_URL uses the request origin", () => {
    expect(resolveRegistryBase("", request)).toEqual({
      ok: true,
      base: new URL("https://minpm-registry.example.workers.dev/"),
    });
  });

  it.each([
    ["https://npm.example.com", "https://npm.example.com/"],
    ["https://example.com/npm", "https://example.com/npm/"],
    ["http://127.0.0.1:8787/npm/", "http://127.0.0.1:8787/npm/"],
  ])("%s → %s", (configured, expected) => {
    expect(resolveRegistryBase(configured, request)).toEqual({ ok: true, base: new URL(expected) });
  });

  it.each([
    "npm.example.com",
    "ftp://npm.example.com/",
    "https://npm.example.com/?token=x",
    "https://npm.example.com/#x",
    "https://user:pass@npm.example.com/",
  ])("%s is a config error", (configured) => {
    expect(resolveRegistryBase(configured, request)).toMatchObject({ ok: false });
  });
});

describe("stripBasePath", () => {
  const root = new URL("https://npm.example.com/");
  const sub = new URL("https://example.com/npm/");

  it.each([
    [root, "/@acme%2fui", "/@acme%2fui"],
    [sub, "/npm/@acme%2fui", "/@acme%2fui"],
    [sub, "/npm/-/ping", "/-/ping"],
    [sub, "/-/ping", null],
    [sub, "/npmx/-/ping", null],
    [sub, "/npm", null],
  ])("%s + %s → %s", (base, path, expected) => {
    expect(stripBasePath(base, path)).toBe(expected);
  });
});
