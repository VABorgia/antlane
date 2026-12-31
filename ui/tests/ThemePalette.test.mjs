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

function makeMockDocument() {
  const elements = new Map();
  return {
    documentElement: {
      dataset: { theme: "dark" },
      style: { colorScheme: "dark", setProperty() {} },
    },
    head: {
      appendChild(el) {
        if (el && el.id) {
          elements.set(el.id, el);
        }
      },
    },
    getElementById(id) {
      return elements.get(id) ?? null;
    },
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        id: "",
        textContent: "",
        remove() {
          if (el.id) elements.delete(el.id);
        },
      };
      return el;
    },
  };
}

before(async () => {
  prevDocument = globalThis.document;
  prevWindow = globalThis.window;

  globalThis.document = makeMockDocument();
  globalThis.window = {};

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "antlane-theme-palette-"));
  const outFile = path.join(tmpDir, "bundle.cjs");
  await esbuild.build({
    stdin: {
      contents: `
        export {
          BUILTIN_THEME_PALETTES,
          CUSTOM_THEME_STYLE_ID,
          DEFAULT_THEME_PALETTE,
          THEME_PALETTE_CSS_ID_STORAGE_KEY,
          THEME_PALETTE_CSS_STORAGE_KEY,
          THEME_PALETTE_STORAGE_KEY,
          THEME_PALETTE_TEXTURE_STORAGE_KEY,
          applyThemePalette,
          getStoredThemePalette,
          isCustomThemePalette,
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
  it("accepts built-in and valid custom palettes and rejects malformed values", () => {
    assert.equal(mod.DEFAULT_THEME_PALETTE, "default");
    assert.equal(mod.isThemePalette("default"), true);
    assert.equal(mod.isThemePalette("atelier"), true);
    assert.equal(mod.isThemePalette("custom:nord-frost"), true);
    assert.equal(mod.isCustomThemePalette("custom:nord-frost"), true);
    assert.equal(mod.isCustomThemePalette("custom:a"), true);
    assert.equal(mod.isCustomThemePalette("custom:0-theme-99"), true);
    assert.equal(mod.isCustomThemePalette("default"), false);
    assert.equal(mod.isCustomThemePalette("atelier"), false);

    for (const bad of [
      "unknown",
      "",
      null,
      undefined,
      "custom:",
      "custom:default",
      "custom:atelier",
      "custom:UPPER",
      "custom:-leading",
      "custom:../evil",
      `custom:${"a".repeat(41)}`,
    ]) {
      assert.equal(mod.isThemePalette(bad), false, `expected invalid: ${String(bad)}`);
      assert.equal(mod.normalizeThemePalette(bad), "default");
    }

    assert.equal(mod.normalizeThemePalette("atelier"), "atelier");
    assert.equal(mod.normalizeThemePalette("default"), "default");
    assert.equal(mod.normalizeThemePalette("custom:nord-frost"), "custom:nord-frost");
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
        createStorage({ [mod.THEME_PALETTE_STORAGE_KEY]: "custom:nord-frost" }),
      ),
      "custom:nord-frost",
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
  it("sets and clears dataset.palette, texture, and custom style tag cleanly", () => {
    const mockDoc = makeMockDocument();
    globalThis.document = mockDoc;
    const root = mockDoc.documentElement;

    mod.applyThemePalette("custom:nord-frost", root, {
      css: `html[data-palette="custom:nord-frost"] { --accent: #88c0d0; }`,
      hasTexture: true,
    });
    assert.equal(root.dataset.palette, "custom:nord-frost");
    assert.equal(root.dataset.paletteTexture, "on");
    assert.equal(root.dataset.theme, "dark");
    assert.ok(mockDoc.getElementById(mod.CUSTOM_THEME_STYLE_ID));

    mod.applyThemePalette("atelier", root);
    assert.equal(root.dataset.palette, "atelier");
    assert.equal("paletteTexture" in root.dataset, false);
    assert.equal(mockDoc.getElementById(mod.CUSTOM_THEME_STYLE_ID), null);

    mod.applyThemePalette("default", root);
    assert.equal("palette" in root.dataset, false);
    assert.equal("paletteTexture" in root.dataset, false);
    assert.equal(root.dataset.theme, "dark");

    // Custom palette without CSS falls back cleanly to default
    mod.applyThemePalette("custom:missing", root);
    assert.equal("palette" in root.dataset, false);
    assert.equal("paletteTexture" in root.dataset, false);
  });
});

describe("builtin theme palette catalog and i18n coverage", () => {
  it("lists default and atelier and translates all theme manager keys across four locales", () => {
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
      "themeManager.openBtn",
      "themeManager.title",
      "themeManager.subtitle",
      "themeManager.importBtn",
      "themeManager.exportTemplateLabel",
      "themeManager.templateExported",
      "themeManager.previewTitle",
      "themeManager.newThemeBadge",
      "themeManager.overwriteBadge",
      "themeManager.overwriteWarning",
      "themeManager.textureBadge",
      "themeManager.textureBadgeShort",
      "themeManager.variantDefined",
      "themeManager.variantInherited",
      "themeManager.warningsTitle",
      "themeManager.importOnlyBtn",
      "themeManager.importAndApplyBtn",
      "themeManager.importedAndApplied",
      "themeManager.importedOnly",
      "themeManager.builtinBadge",
      "themeManager.activeBadge",
      "themeManager.builtinDefaultDesc",
      "themeManager.builtinAtelierDesc",
      "themeManager.emptyCustom",
      "themeManager.useBtn",
      "themeManager.inUseBtn",
      "themeManager.deleteBtn",
      "themeManager.deleteAria",
      "themeManager.deleted",
      "themeManager.deletedFallback",
      "themeManager.backupMissingFallback",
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
  it("matches applyThemePalette(getStoredThemePalette(...)) across built-in and custom palettes", () => {
    const html = fs.readFileSync(path.join(uiRoot, "index.html"), "utf8");
    const match = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(match, "index.html inline pre-paint script must exist");
    const inlineScript = match[1];

    const customCss = `html[data-palette="custom:nord-frost"]{--accent:#88c0d0;}`;
    const cases = [
      {
        name: "invalid localStorage falls back to injected atelier",
        storage: { [mod.THEME_PALETTE_STORAGE_KEY]: "invalid" },
        windowInject: { __ANTLANE_PALETTE__: "atelier" },
        expectedPalette: "atelier",
        expectedTexture: undefined,
        expectedStyle: false,
      },
      {
        name: "explicit default overrides injected atelier",
        storage: { [mod.THEME_PALETTE_STORAGE_KEY]: "default" },
        windowInject: { __ANTLANE_PALETTE__: "atelier" },
        expectedPalette: undefined,
        expectedTexture: undefined,
        expectedStyle: false,
      },
      {
        name: "empty localStorage falls back to injected atelier",
        storage: {},
        windowInject: { __ANTLANE_PALETTE__: "atelier" },
        expectedPalette: "atelier",
        expectedTexture: undefined,
        expectedStyle: false,
      },
      {
        name: "invalid localStorage and invalid injected clear palette",
        storage: { [mod.THEME_PALETTE_STORAGE_KEY]: "invalid" },
        windowInject: { __ANTLANE_PALETTE__: "evil" },
        expectedPalette: undefined,
        expectedTexture: undefined,
        expectedStyle: false,
      },
      {
        name: "custom palette with matching cached CSS and texture renders pre-paint",
        storage: {
          [mod.THEME_PALETTE_STORAGE_KEY]: "custom:nord-frost",
          [mod.THEME_PALETTE_CSS_ID_STORAGE_KEY]: "custom:nord-frost",
          [mod.THEME_PALETTE_CSS_STORAGE_KEY]: customCss,
          [mod.THEME_PALETTE_TEXTURE_STORAGE_KEY]: "1",
        },
        windowInject: {},
        expectedPalette: "custom:nord-frost",
        expectedTexture: "on",
        expectedStyle: true,
      },
      {
        name: "custom palette with injected CSS wins without localStorage cache",
        storage: {},
        windowInject: {
          __ANTLANE_PALETTE__: "custom:nord-frost",
          __ANTLANE_CUSTOM_THEME_CSS__: customCss,
          __ANTLANE_CUSTOM_THEME_HAS_TEXTURE__: true,
        },
        expectedPalette: "custom:nord-frost",
        expectedTexture: "on",
        expectedStyle: true,
      },
      {
        name: "custom palette missing CSS safely falls back to default",
        storage: {
          [mod.THEME_PALETTE_STORAGE_KEY]: "custom:nord-frost",
        },
        windowInject: {},
        expectedPalette: undefined,
        expectedTexture: undefined,
        expectedStyle: false,
      },
      {
        name: "custom palette with mismatched cached CSS id falls back to default",
        storage: {
          [mod.THEME_PALETTE_STORAGE_KEY]: "custom:nord-frost",
          [mod.THEME_PALETTE_CSS_ID_STORAGE_KEY]: "custom:other",
          [mod.THEME_PALETTE_CSS_STORAGE_KEY]: customCss,
        },
        windowInject: {},
        expectedPalette: undefined,
        expectedTexture: undefined,
        expectedStyle: false,
      },
    ];

    for (const tc of cases) {
      const storageApi = {
        getItem: (key) =>
          Object.prototype.hasOwnProperty.call(tc.storage, key)
            ? tc.storage[key]
            : null,
      };
      const htmlDoc = makeMockDocument();
      htmlDoc.documentElement.dataset.palette = "stale";
      htmlDoc.documentElement.dataset.paletteTexture = "on";
      const sandbox = {
        localStorage: storageApi,
        document: htmlDoc,
        window: {
          innerWidth: 1120,
          matchMedia: () => ({ matches: true }),
          ...tc.windowInject,
        },
      };
      vm.runInNewContext(inlineScript, sandbox);

      const prevWin = globalThis.window;
      const prevDoc = globalThis.document;
      const themeDoc = makeMockDocument();
      themeDoc.documentElement.dataset.palette = "stale";
      themeDoc.documentElement.dataset.paletteTexture = "on";
      globalThis.window = { ...tc.windowInject, localStorage: storageApi };
      globalThis.document = themeDoc;
      try {
        mod.applyThemePalette(
          mod.getStoredThemePalette(storageApi),
          themeDoc.documentElement,
        );
      } finally {
        globalThis.window = prevWin;
        globalThis.document = prevDoc;
      }

      assert.equal(htmlDoc.documentElement.dataset.palette, tc.expectedPalette, tc.name);
      assert.equal(themeDoc.documentElement.dataset.palette, tc.expectedPalette, tc.name);
      assert.equal(
        htmlDoc.documentElement.dataset.paletteTexture,
        tc.expectedTexture,
        tc.name,
      );
      assert.equal(
        themeDoc.documentElement.dataset.paletteTexture,
        tc.expectedTexture,
        tc.name,
      );
      assert.equal(
        Boolean(htmlDoc.getElementById(mod.CUSTOM_THEME_STYLE_ID)),
        tc.expectedStyle,
        tc.name,
      );
      assert.equal(
        Boolean(themeDoc.getElementById(mod.CUSTOM_THEME_STYLE_ID)),
        tc.expectedStyle,
        tc.name,
      );
    }
  });
});

describe("custom theme CSS rounded-rectangle compliance", () => {
  it("avoids pill/capsule border-radius values in theme manager styles", () => {
    const css = fs.readFileSync(path.join(uiRoot, "src/styles.css"), "utf8");
    const marker = "/* Theme Style SettingRow control group & Theme Manager modal */";
    const startIdx = css.indexOf(marker);
    assert.ok(startIdx >= 0, "theme manager CSS section must exist");
    const section = css.slice(startIdx);
    assert.equal(
      /border-radius\s*:\s*999\d*px/i.test(section),
      false,
      "theme manager styles must not use pill/capsule border-radius",
    );
  });
});
