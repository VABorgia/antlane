import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uiRoot = path.resolve(__dirname, "..");
const require = createRequire(path.join(uiRoot, "package.json"));
const esbuild = require("esbuild");

let tmpDir;
let mod;
let prevDocument;
let prevWindow;

before(async () => {
  prevDocument = globalThis.document;
  prevWindow = globalThis.window;

  globalThis.document = {
    documentElement: {
      dataset: { theme: "dark" },
      style: { colorScheme: "dark" },
    },
  };
  globalThis.window = {};

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "antlane-theme-palette-"));
  const outFile = path.join(tmpDir, "bundle.cjs");
  await esbuild.build({
    stdin: {
      contents: `
        export {
          BUILTIN_THEME_PALETTES,
          DEFAULT_THEME_PALETTE,
          THEME_PALETTE_STORAGE_KEY,
          applyThemePalette,
          getStoredThemePalette,
          isThemePalette,
          normalizeThemePalette,
          readStoredThemePaletteOrNull,
        } from "./src/theme.ts";
        export { translate } from "./src/i18n.ts";
      `,
      resolveDir: uiRoot,
      loader: "ts",
    },
    bundle: true,
    format: "cjs",
    platform: "node",
    plugins: [
      {
        name: "mock-tauri-core",
        setup(build) {
          build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
            path: "mock-tauri-core",
            namespace: "mock",
          }));
          build.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
            contents: `export function invoke() { return Promise.resolve(null); }`,
            loader: "js",
          }));
        },
      },
    ],
    outfile: outFile,
  });

  mod = require(outFile);
});

after(() => {
  if (prevDocument === undefined) {
    delete globalThis.document;
  } else {
    globalThis.document = prevDocument;
  }
  if (prevWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = prevWindow;
  }
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe("theme palette validation and normalization", () => {
  it("accepts default and atelier and normalizes unknown values to default", () => {
    assert.equal(mod.DEFAULT_THEME_PALETTE, "default");
    assert.equal(mod.isThemePalette("default"), true);
    assert.equal(mod.isThemePalette("atelier"), true);
    assert.equal(mod.isThemePalette("unknown"), false);
    assert.equal(mod.isThemePalette(""), false);
    assert.equal(mod.isThemePalette(null), false);
    assert.equal(mod.isThemePalette(undefined), false);

    assert.equal(mod.normalizeThemePalette("atelier"), "atelier");
    assert.equal(mod.normalizeThemePalette("default"), "default");
    assert.equal(mod.normalizeThemePalette("future-theme"), "default");
    assert.equal(mod.normalizeThemePalette(null), "default");
    assert.equal(mod.normalizeThemePalette(undefined), "default");
  });
});

describe("theme palette storage and fallback resolution", () => {
  it("reads localStorage, falls back to __ANTLANE_PALETTE__, and defaults cleanly", () => {
    const createStorage = (map) => ({
      getItem: (key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null),
    });

    globalThis.window = {};
    assert.equal(mod.readStoredThemePaletteOrNull(createStorage({})), null);
    assert.equal(mod.getStoredThemePalette(createStorage({})), "default");

    assert.equal(
      mod.readStoredThemePaletteOrNull(
        createStorage({ [mod.THEME_PALETTE_STORAGE_KEY]: "atelier" }),
      ),
      "atelier",
    );
    assert.equal(
      mod.getStoredThemePalette(
        createStorage({ [mod.THEME_PALETTE_STORAGE_KEY]: "atelier" }),
      ),
      "atelier",
    );

    // Invalid stored value falls through to injected native palette or default
    globalThis.window = { __ANTLANE_PALETTE__: "atelier" };
    assert.equal(
      mod.readStoredThemePaletteOrNull(
        createStorage({ [mod.THEME_PALETTE_STORAGE_KEY]: "invalid" }),
      ),
      null,
    );
    assert.equal(
      mod.getStoredThemePalette(
        createStorage({ [mod.THEME_PALETTE_STORAGE_KEY]: "invalid" }),
      ),
      "atelier",
    );

    // Explicit stored "default" overrides injected "atelier"
    assert.equal(
      mod.getStoredThemePalette(
        createStorage({ [mod.THEME_PALETTE_STORAGE_KEY]: "default" }),
      ),
      "default",
    );

    // Invalid injected value falls back to "default"
    globalThis.window = { __ANTLANE_PALETTE__: "evil" };
    assert.equal(mod.getStoredThemePalette(createStorage({})), "default");

    // Storage throwing errors falls back gracefully
    globalThis.window = { __ANTLANE_PALETTE__: "atelier" };
    const throwingStorage = {
      getItem() {
        throw new Error("denied");
      },
    };
    assert.equal(mod.readStoredThemePaletteOrNull(throwingStorage), null);
    assert.equal(mod.getStoredThemePalette(throwingStorage), "atelier");
  });
});

describe("applyThemePalette and DOM coexistence with data-theme", () => {
  it("sets and clears dataset.palette without altering dataset.theme", () => {
    const root = { dataset: { theme: "dark" } };

    mod.applyThemePalette("atelier", root);
    assert.equal(root.dataset.palette, "atelier");
    assert.equal(root.dataset.theme, "dark");

    mod.applyThemePalette("default", root);
    assert.equal("palette" in root.dataset, false);
    assert.equal(root.dataset.theme, "dark");
  });
});

describe("builtin theme palette catalog and i18n coverage", () => {
  it("lists default and atelier with translated labels in all four locales", () => {
    assert.deepEqual(
      mod.BUILTIN_THEME_PALETTES.map((p) => p.id),
      ["default", "atelier"],
    );

    const locales = ["zh-CN", "zh-TW", "en", "ru"];
    const keys = [
      ...mod.BUILTIN_THEME_PALETTES.map((p) => p.labelKey),
      "settings.themeTitle",
      "settings.themeAria",
      "settings.themePaletteTitle",
      "settings.themePaletteDesc",
      "settings.themePaletteAria",
    ];
    for (const locale of locales) {
      for (const key of keys) {
        const value = mod.translate(locale, key);
        assert.equal(typeof value, "string");
        assert.ok(value.trim().length > 0, `empty translation for ${locale}:${key}`);
        assert.notEqual(value, key, `missing translation for ${locale}:${key}`);
      }
    }
  });
});

describe("index.html pre-paint palette script parity with theme.ts", () => {
  it("matches applyThemePalette(getStoredThemePalette(...)) across invalid and injected values", () => {
    const html = fs.readFileSync(path.join(uiRoot, "index.html"), "utf8");
    const match = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(match, "index.html inline pre-paint script must exist");
    const inlineScript = match[1];

    const cases = [
      {
        name: "invalid localStorage falls back to injected atelier",
        storage: { [mod.THEME_PALETTE_STORAGE_KEY]: "invalid" },
        injected: "atelier",
        expected: "atelier",
      },
      {
        name: "explicit default overrides injected atelier",
        storage: { [mod.THEME_PALETTE_STORAGE_KEY]: "default" },
        injected: "atelier",
        expected: undefined,
      },
      {
        name: "empty localStorage falls back to injected atelier",
        storage: {},
        injected: "atelier",
        expected: "atelier",
      },
      {
        name: "invalid localStorage and invalid injected clear palette",
        storage: { [mod.THEME_PALETTE_STORAGE_KEY]: "invalid" },
        injected: "evil",
        expected: undefined,
      },
    ];

    for (const tc of cases) {
      const storageApi = {
        getItem: (key) =>
          Object.prototype.hasOwnProperty.call(tc.storage, key)
            ? tc.storage[key]
            : null,
      };
      const htmlRoot = {
        dataset: { palette: "stale" },
        style: { setProperty() {} },
      };
      const sandbox = {
        localStorage: storageApi,
        document: { documentElement: htmlRoot },
        window: {
          innerWidth: 1120,
          matchMedia: () => ({ matches: true }),
          __ANTLANE_PALETTE__: tc.injected,
        },
      };
      vm.runInNewContext(inlineScript, sandbox);

      const prevWin = globalThis.window;
      globalThis.window = { __ANTLANE_PALETTE__: tc.injected };
      const themeRoot = { dataset: { palette: "stale" } };
      try {
        mod.applyThemePalette(mod.getStoredThemePalette(storageApi), themeRoot);
      } finally {
        globalThis.window = prevWin;
      }

      assert.equal(htmlRoot.dataset.palette, tc.expected, tc.name);
      assert.equal(themeRoot.dataset.palette, tc.expected, tc.name);
    }
  });
});
