import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uiRoot = path.resolve(__dirname, "..");
const require = createRequire(path.join(uiRoot, "package.json"));
const esbuild = require("esbuild");

let tmpDir;
let React;
let renderToStaticMarkup;
let mod;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "antlane-admin-tip-test-"));
  const outFile = path.join(tmpDir, "bundle.cjs");
  await esbuild.build({
    stdin: {
      contents: `
        export * as React from "react";
        export { renderToStaticMarkup } from "react-dom/server";
        export {
          isStandardUserAdminLocked,
          getAdminRequiredTooltip,
          getAdminReadOnlyTooltip,
        } from "./src/adminTooltip.ts";
        export { translate } from "./src/i18n.ts";
        export { CustomSelect, ToggleSwitch } from "./src/components/Controls.tsx";
        export { Button } from "./src/components/ui/Button.tsx";
        export { SegmentedControl } from "./src/components/ui/SegmentedControl.tsx";
      `,
      resolveDir: uiRoot,
      loader: "ts",
    },
    bundle: true,
    format: "cjs",
    platform: "node",
    jsx: "automatic",
    outfile: outFile,
  });

  mod = require(outFile);
  React = mod.React;
  renderToStaticMarkup = mod.renderToStaticMarkup;
});

after(() => {
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe("isStandardUserAdminLocked", () => {
  it("returns true only when service is online and isElevated is strictly false", () => {
    assert.equal(mod.isStandardUserAdminLocked(false, false), true);
    assert.equal(mod.isStandardUserAdminLocked(false, true), false);
    assert.equal(mod.isStandardUserAdminLocked(false, null), false);
    assert.equal(mod.isStandardUserAdminLocked(false, undefined), false);
    assert.equal(mod.isStandardUserAdminLocked(true, false), false);
    assert.equal(mod.isStandardUserAdminLocked(true, true), false);
    assert.equal(mod.isStandardUserAdminLocked(true, null), false);
  });
});

describe("getAdminRequiredTooltip", () => {
  const t = (key) => mod.translate("en", key);

  it("returns fallbackTitle when unlocked", () => {
    assert.equal(mod.getAdminRequiredTooltip(t, false), undefined);
    assert.equal(
      mod.getAdminRequiredTooltip(t, false, {
        actionLabel: "Edit",
        fallbackTitle: "Edit rule",
      }),
      "Edit rule",
    );
  });

  it("returns unified tip when locked without actionLabel", () => {
    assert.equal(
      mod.getAdminRequiredTooltip(t, true),
      mod.translate("en", "common.adminRequiredTip"),
    );
    assert.equal(
      mod.getAdminRequiredTooltip(t, true, { actionLabel: "   " }),
      mod.translate("en", "common.adminRequiredTip"),
    );
  });

  it("prefixes actionLabel for icon-only buttons when locked", () => {
    assert.equal(
      mod.getAdminRequiredTooltip(t, true, {
        actionLabel: "Delete",
        fallbackTitle: "Delete",
      }),
      `Delete — ${mod.translate("en", "common.adminRequiredTip")}`,
    );
  });
});

describe("common.adminRequiredTip & adminReadOnlyTip i18n coverage", () => {
  it("provides non-empty copy in all supported locales", () => {
    for (const locale of ["zh-CN", "zh-TW", "en", "ru"]) {
      for (const key of ["common.adminRequiredTip", "common.adminReadOnlyTip"]) {
        const value = mod.translate(locale, key);
        assert.equal(
          typeof value === "string" && value.trim().length > 0,
          true,
          `Missing ${key} for ${locale}`,
        );
      }
      assert.notEqual(
        mod.translate(locale, "common.adminRequiredTip"),
        mod.translate(locale, "common.adminReadOnlyTip"),
        `Expected distinct click-to-elevate and read-only tips for ${locale}`,
      );
    }
  });

  it("getAdminReadOnlyTooltip returns fallbackTitle when unlocked and read-only tip when locked", () => {
    const t = (key) => mod.translate("en", key);
    assert.equal(
      mod.getAdminReadOnlyTooltip(t, false, { fallbackTitle: "Edit" }),
      "Edit",
    );
    assert.equal(
      mod.getAdminReadOnlyTooltip(t, true),
      mod.translate("en", "common.adminReadOnlyTip"),
    );
    assert.equal(
      mod.getAdminReadOnlyTooltip(t, true, { actionLabel: "Port" }),
      `Port — ${mod.translate("en", "common.adminReadOnlyTip")}`,
    );
  });
});

describe("CustomSelect title prop", () => {
  it("forwards title onto the trigger button when disabled", () => {
    const html = renderToStaticMarkup(
      React.createElement(mod.CustomSelect, {
        value: "info",
        options: [{ value: "info", label: "Info" }],
        onChange: () => {},
        disabled: true,
        ariaLabel: "Log level",
        title: "Requires Administrator privileges.",
      }),
    );

    assert.match(html, /<button\b[^>]*disabled=""/);
    assert.match(html, /title="Requires Administrator privileges\."/);
  });
});

describe("UAC shield click-to-elevate controls", () => {
  it("renders inline and corner UAC shields on Button without disabling when uacLocked", () => {
    const inlineHtml = renderToStaticMarkup(
      React.createElement(
        mod.Button,
        {
          variant: "primary",
          uacLocked: true,
          onUacElevate: () => {},
          title: "Elevate",
        },
        "Save",
      ),
    );
    assert.match(inlineHtml, /data-uac-locked="true"/);
    assert.match(inlineHtml, /uac-shield-icon/);
    assert.match(inlineHtml, /uac-shield-inline/);
    assert.doesNotMatch(inlineHtml, /\bdisabled=""/);

    const iconHtml = renderToStaticMarkup(
      React.createElement(
        mod.Button,
        {
          variant: "ghost",
          iconOnly: true,
          uacLocked: true,
          onUacElevate: () => {},
          "aria-label": "Edit",
        },
        "E",
      ),
    );
    assert.match(iconHtml, /data-uac-locked="true"/);
    assert.match(iconHtml, /uac-shield-corner/);
    assert.match(iconHtml, /uac-shield-icon/);
    assert.doesNotMatch(iconHtml, /\bdisabled=""/);

    const explicitHtml = renderToStaticMarkup(
      React.createElement(
        mod.Button,
        {
          variant: "primary",
          showUacShield: true,
        },
        "Relaunch as Administrator",
      ),
    );
    assert.match(explicitHtml, /uac-shield-icon/);
    assert.match(explicitHtml, /uac-shield-inline/);
  });

  it("renders UAC shield badge alongside enabled ToggleSwitch when uacLocked", () => {
    const html = renderToStaticMarkup(
      React.createElement(mod.ToggleSwitch, {
        checked: false,
        onChange: () => {},
        uacLocked: true,
        onUacElevate: () => {},
        ariaLabel: "Engine",
      }),
    );
    assert.match(html, /uac-control-wrap is-uac-locked/);
    assert.match(html, /uac-shield-icon/);
    assert.match(html, /data-uac-locked="true"/);
    assert.doesNotMatch(html, /\bdisabled=""/);
  });

  it("renders UAC shield badge alongside enabled CustomSelect when uacLocked", () => {
    const html = renderToStaticMarkup(
      React.createElement(mod.CustomSelect, {
        value: "info",
        options: [{ value: "info", label: "Info" }],
        onChange: () => {},
        uacLocked: true,
        onUacElevate: () => {},
        ariaLabel: "Log level",
      }),
    );
    assert.match(html, /uac-control-wrap is-uac-locked/);
    assert.match(html, /uac-shield-icon/);
    assert.match(html, /data-uac-locked="true"/);
    assert.doesNotMatch(html, /\bdisabled=""/);
  });

  it("renders UAC shields for group and per-option SegmentedControl locks", () => {
    const groupHtml = renderToStaticMarkup(
      React.createElement(mod.SegmentedControl, {
        value: "off",
        options: [
          { value: "off", label: "Off" },
          { value: "system_transparent", label: "System" },
        ],
        onChange: () => {},
        uacLocked: true,
        onUacElevate: () => {},
        ariaLabel: "DNS Scope",
      }),
    );
    assert.match(groupHtml, /uac-control-wrap is-uac-locked/);
    assert.match(groupHtml, /uac-shield-icon/);
    assert.match(groupHtml, /data-uac-locked="true"/);
    assert.doesNotMatch(groupHtml, /\bdisabled=""/);

    const optHtml = renderToStaticMarkup(
      React.createElement(mod.SegmentedControl, {
        value: "rules",
        options: [
          { value: "rules", label: "Rules" },
          { value: "apps", label: "Apps", uacLocked: true },
        ],
        onChange: () => {},
        ariaLabel: "Breakdown",
      }),
    );
    assert.doesNotMatch(optHtml, /uac-control-wrap/);
    const appsBtn = optHtml.match(/<button[^>]*>[\s\S]*?Apps<\/button>/)?.[0] ?? "";
    assert.match(appsBtn, /data-uac-locked="true"/);
    assert.match(appsBtn, /uac-shield-icon/);
    assert.doesNotMatch(appsBtn, /\bdisabled=""/);
  });
});
