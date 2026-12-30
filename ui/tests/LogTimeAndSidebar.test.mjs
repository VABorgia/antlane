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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "antlane-log-time-sidebar-"));
  const outFile = path.join(tmpDir, "bundle.cjs");
  await esbuild.build({
    stdin: {
      contents: `
        export * as React from "react";
        export { renderToStaticMarkup } from "react-dom/server";
        export {
          createLogCalendarSnapshot,
          formatLogRowTimestamp,
          hasNonTodayTimestamps,
          isSameLocalCalendarDay,
          isSameLogCalendarSnapshot,
        } from "./src/logTimeHelpers.ts";
        export {
          SIDEBAR_COLLAPSED_STORAGE_KEY,
          readStoredSidebarCollapsed,
          writeStoredSidebarCollapsed,
          shouldHandleSidebarToggleShortcut,
        } from "./src/sidebarState.ts";
        export {
          DEFAULT_WORKSPACE_WIDTH_MODE,
          WORKSPACE_WIDTH_STORAGE_KEY,
          applyWorkspaceWidth,
          isWorkspaceWidthMode,
          readStoredWorkspaceWidth,
          writeStoredWorkspaceWidth,
        } from "./src/workspaceWidth.ts";
        export {
          Sidebar,
          shouldRepositionTooltipOnSidebarTransition,
        } from "./src/components/Sidebar.tsx";
        export { TitleBar } from "./src/components/TitleBar.tsx";
        export { translate } from "./src/i18n.ts";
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

describe("logTimeHelpers", () => {
  it("formats same-day timestamps as HH:MM:SS and non-today timestamps as MM-DD HH:MM:SS", () => {
    const ref = new Date(2026, 11, 30, 10, 0, 0); // 2026-12-30 10:00:00 local
    const sameDay = new Date(2026, 11, 30, 9, 5, 7).getTime();
    const yesterday = new Date(2026, 11, 29, 17, 26, 8).getTime();
    const prevMonth = new Date(2026, 10, 3, 4, 2, 1).getTime();
    const prevYear = new Date(2025, 0, 1, 0, 0, 0).getTime();

    const sameRes = mod.formatLogRowTimestamp(sameDay, "zh-CN", ref);
    assert.equal(sameRes.text, "09:05:07");
    assert.equal(sameRes.isNonToday, false);
    assert.match(sameRes.fullTitle, /2026/);

    const yestRes = mod.formatLogRowTimestamp(yesterday, "zh-CN", ref);
    assert.equal(yestRes.text, "12-29 17:26:08");
    assert.equal(yestRes.isNonToday, true);
    assert.ok(!yestRes.text.includes("2026"));
    assert.match(yestRes.fullTitle, /2026/);

    const pmRes = mod.formatLogRowTimestamp(prevMonth, "en", ref);
    assert.equal(pmRes.text, "11-03 04:02:01");
    assert.equal(pmRes.isNonToday, true);
    assert.match(pmRes.fullTitle, /2026/);

    const pyRes = mod.formatLogRowTimestamp(prevYear, "en", ref);
    assert.equal(pyRes.text, "01-01 00:00:00");
    assert.equal(pyRes.isNonToday, true);
    assert.ok(!pyRes.text.includes("2025"));
    assert.match(pyRes.fullTitle, /2025/);
  });

  it("handles null, undefined, and NaN timestamps gracefully", () => {
    for (const bad of [null, undefined, Number.NaN, Infinity]) {
      assert.deepEqual(mod.formatLogRowTimestamp(bad, "en"), {
        text: "",
        isNonToday: false,
        fullTitle: "",
      });
    }
  });

  it("detects whether any row falls outside reference local calendar day", () => {
    const ref = new Date(2026, 11, 30, 12, 0, 0);
    const todayA = new Date(2026, 11, 30, 0, 0, 1).getTime();
    const todayB = new Date(2026, 11, 30, 23, 59, 59).getTime();
    const yesterday = new Date(2026, 11, 29, 23, 59, 59).getTime();

    assert.equal(mod.hasNonTodayTimestamps([], ref), false);
    assert.equal(mod.hasNonTodayTimestamps([null, todayA, todayB], ref), false);
    assert.equal(
      mod.hasNonTodayTimestamps([todayA, yesterday, todayB], ref),
      true,
    );
  });

  it("keeps fullTitle wall-clock time aligned with inline text when TZ changes at runtime", () => {
    const originalTz = process.env.TZ;
    const ts = Date.UTC(2026, 11, 29, 20, 15, 0);
    try {
      process.env.TZ = "UTC";
      const utcRes = mod.formatLogRowTimestamp(ts, "en", new Date(ts));
      assert.equal(utcRes.text, "20:15:00");
      assert.ok(utcRes.fullTitle.includes("20:15:00"), utcRes.fullTitle);

      process.env.TZ = "Asia/Shanghai";
      const shRes = mod.formatLogRowTimestamp(ts, "en", new Date(ts));
      assert.equal(shRes.text, "04:15:00");
      assert.ok(shRes.fullTitle.includes("04:15:00"), shRes.fullTitle);
    } finally {
      if (originalTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTz;
      }
    }
  });

  it("detects runtime timezone change via immutable LogCalendarSnapshot values", () => {
    const originalTz = process.env.TZ;
    const ts = Date.UTC(2026, 11, 29, 20, 15, 0);
    try {
      process.env.TZ = "UTC";
      const snapUtc = mod.createLogCalendarSnapshot(new Date(ts));
      const snapUtcAgain = mod.createLogCalendarSnapshot(new Date(ts + 60_000));
      assert.equal(mod.isSameLogCalendarSnapshot(snapUtc, snapUtcAgain), true);

      process.env.TZ = "Asia/Shanghai";
      const snapShanghai = mod.createLogCalendarSnapshot(new Date(ts));
      assert.equal(mod.isSameLogCalendarSnapshot(snapUtc, snapShanghai), false);

      // Winter timestamp where America/Denver and America/Phoenix share UTC-7 offset
      const winterTs = Date.UTC(2026, 0, 15, 18, 0, 0);
      process.env.TZ = "America/Denver";
      const snapDenver = mod.createLogCalendarSnapshot(new Date(winterTs));
      process.env.TZ = "America/Phoenix";
      const snapPhoenix = mod.createLogCalendarSnapshot(new Date(winterTs));
      assert.equal(snapDenver.tzOffsetMin, snapPhoenix.tzOffsetMin);
      assert.notEqual(snapDenver.timeZone, snapPhoenix.timeZone);
      assert.equal(mod.isSameLogCalendarSnapshot(snapDenver, snapPhoenix), false);
    } finally {
      if (originalTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTz;
      }
    }
  });
});

describe("sidebarState helpers", () => {
  it("reads and writes collapsed preference via provided storage", () => {
    const data = new Map();
    const storage = {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, v),
    };
    assert.equal(mod.readStoredSidebarCollapsed(storage), false);
    mod.writeStoredSidebarCollapsed(true, storage);
    assert.equal(data.get(mod.SIDEBAR_COLLAPSED_STORAGE_KEY), "true");
    assert.equal(mod.readStoredSidebarCollapsed(storage), true);
    mod.writeStoredSidebarCollapsed(false, storage);
    assert.equal(mod.readStoredSidebarCollapsed(storage), false);
  });

  it("matches Ctrl+B / Cmd+B only outside editable elements", () => {
    assert.equal(
      mod.shouldHandleSidebarToggleShortcut({
        key: "b",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: { tagName: "DIV" },
      }),
      true,
    );
    assert.equal(
      mod.shouldHandleSidebarToggleShortcut({
        key: "B",
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: false,
        target: { tagName: "BODY" },
      }),
      true,
    );
    assert.equal(
      mod.shouldHandleSidebarToggleShortcut({
        key: "b",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        target: { tagName: "DIV" },
      }),
      false,
    );
    assert.equal(
      mod.shouldHandleSidebarToggleShortcut({
        key: "b",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: true,
        target: { tagName: "DIV" },
      }),
      false,
    );
    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      assert.equal(
        mod.shouldHandleSidebarToggleShortcut({
          key: "b",
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target,
        }),
        false,
      );
    }
  });
});

describe("Collapsible Sidebar & TitleBar rendering", () => {
  const t = (key, params) => mod.translate("zh-CN", key, params);

  it("renders Sidebar in collapsed icon-rail mode with tooltips and interactive footer buttons", () => {
    const html = renderToStaticMarkup(
      React.createElement(mod.Sidebar, {
        page: "dashboard",
        onSelectPage: () => {},
        collapsed: true,
        protectState: "ok",
        isElevated: false,
        proxiesCount: 8,
        rulesCount: 5,
        routingRulesCount: 120,
        customRulesCount: 2,
        profilesCount: 1,
        presetsCount: 3,
        mihomoProxiesSnap: null,
        hasUpdate: true,
        relaunchingAdmin: false,
        relaunchingStandard: false,
        onRelaunchAsAdmin: () => {},
        onRelaunchAsStandardUser: () => {},
        t,
      }),
    );

    assert.match(html, /class="sidebar is-collapsed"/);
    assert.match(html, /title="应用规则 \(5\)"/);
    assert.match(html, /class="sidebar-protect-status is-ok/);
    assert.match(html, /class="sidebar-priv-trigger/);
    assert.match(html, /aria-label="普通用户模式 - /);

    const rightPlacementCount = (html.match(/data-tooltip-placement="right"/g) ?? []).length;
    assert.equal(rightPlacementCount, 13);
  });

  it("omits right tooltip placement when Sidebar is expanded", () => {
    const html = renderToStaticMarkup(
      React.createElement(mod.Sidebar, {
        page: "dashboard",
        onSelectPage: () => {},
        collapsed: false,
        protectState: "ok",
        isElevated: false,
        proxiesCount: 8,
        rulesCount: 5,
        routingRulesCount: 120,
        customRulesCount: 2,
        profilesCount: 1,
        presetsCount: 3,
        mihomoProxiesSnap: null,
        hasUpdate: false,
        relaunchingAdmin: false,
        relaunchingStandard: false,
        onRelaunchAsAdmin: () => {},
        onRelaunchAsStandardUser: () => {},
        t,
      }),
    );

    assert.doesNotMatch(html, /data-tooltip-placement="right"/);
  });

  it("repositions tooltips only on the sidebar element's width transitionend", () => {
    const aside = {};
    const child = {};
    assert.equal(
      mod.shouldRepositionTooltipOnSidebarTransition({
        target: aside,
        currentTarget: aside,
        propertyName: "width",
      }),
      true,
    );
    assert.equal(
      mod.shouldRepositionTooltipOnSidebarTransition({
        target: child,
        currentTarget: aside,
        propertyName: "width",
      }),
      false,
    );
    assert.equal(
      mod.shouldRepositionTooltipOnSidebarTransition({
        target: aside,
        currentTarget: aside,
        propertyName: "padding-left",
      }),
      false,
    );
    assert.equal(
      mod.shouldRepositionTooltipOnSidebarTransition({
        target: aside,
        currentTarget: aside,
        propertyName: "background-color",
      }),
      false,
    );
  });

  it("renders TitleBar toggle button with aria-expanded reflecting collapsed state", () => {
    const expandedHtml = renderToStaticMarkup(
      React.createElement(mod.TitleBar, {
        appVersion: "1.7.1",
        isMaximized: false,
        sidebarCollapsed: false,
        onToggleSidebar: () => {},
        onStartDragging: () => {},
        onMinimize: () => {},
        onToggleMaximize: () => {},
        onClose: () => {},
        t,
      }),
    );
    assert.match(expandedHtml, /class="titlebar-sidebar-toggle"/);
    assert.match(expandedHtml, /aria-expanded="true"/);

    const collapsedHtml = renderToStaticMarkup(
      React.createElement(mod.TitleBar, {
        appVersion: "1.7.1",
        isMaximized: false,
        sidebarCollapsed: true,
        onToggleSidebar: () => {},
        onStartDragging: () => {},
        onMinimize: () => {},
        onToggleMaximize: () => {},
        onClose: () => {},
        t,
      }),
    );
    assert.match(collapsedHtml, /aria-expanded="false"/);
  });
});

describe("workspaceWidth helpers and i18n", () => {
  it("defaults to medium on missing or invalid storage values and round-trips valid modes", () => {
    const data = new Map();
    const storage = {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, v),
    };

    assert.equal(mod.readStoredWorkspaceWidth(storage), "medium");
    data.set(mod.WORKSPACE_WIDTH_STORAGE_KEY, "invalid-value");
    assert.equal(mod.readStoredWorkspaceWidth(storage), "medium");

    for (const mode of ["narrow", "medium", "wide"]) {
      mod.writeStoredWorkspaceWidth(mode, storage);
      assert.equal(data.get(mod.WORKSPACE_WIDTH_STORAGE_KEY), mode);
      assert.equal(mod.readStoredWorkspaceWidth(storage), mode);
    }

    const fakeRoot = { dataset: {} };
    mod.applyWorkspaceWidth("wide", fakeRoot);
    assert.equal(fakeRoot.dataset.workspaceWidth, "wide");
  });

  it("provides workspace width translations across all four locales", () => {
    for (const locale of ["zh-CN", "zh-TW", "en", "ru"]) {
      for (const key of [
        "settings.workspaceWidthTitle",
        "settings.workspaceWidthNarrow",
        "settings.workspaceWidthMedium",
        "settings.workspaceWidthWide",
      ]) {
        const value = mod.translate(locale, key);
        assert.equal(typeof value, "string");
        assert.ok(value.trim().length > 0 && value !== key, `${locale}: ${key}`);
      }
    }
  });
});

describe("styles.css regression checks for dated logs, collapsed sidebar, and UAC geometry", () => {
  it("defines uniform 98px dated columns, 58px collapsed rail, and rounded-rect toggle button", () => {
    const css = fs.readFileSync(path.join(uiRoot, "src", "styles.css"), "utf8");
    assert.match(
      css,
      /\.conn-log-list\.has-dated-rows\s+\.conn-log-row\s*\{[^}]*98px/,
    );
    assert.match(
      css,
      /\.syslog-viewport\.has-dated-rows\s+\.syslog-time\s*\{[^}]*min-width:\s*98px;/,
    );
    assert.match(css, /\.syslog-row\s*\{[^}]*min-height:\s*36px;/);
    assert.match(css, /\.syslog-row\s*\{[^}]*line-height:\s*18px;/);
    assert.match(
      css,
      /:root\[data-workspace-width="narrow"\]\s*\{[^}]*--workspace-max-width:\s*1000px;/,
    );
    assert.match(
      css,
      /:root\[data-workspace-width="medium"\]\s*\{[^}]*--workspace-max-width:\s*1200px;/,
    );
    assert.match(
      css,
      /:root\[data-workspace-width="wide"\]\s*\{[^}]*--workspace-max-width:\s*100%;/,
    );
    assert.match(css, /\.sidebar\.is-collapsed\s*\{[^}]*width:\s*58px;/);
    const toggleMatch = css.match(/\.titlebar-sidebar-toggle\s*\{([^}]*)\}/);
    assert.ok(toggleMatch, "Expected .titlebar-sidebar-toggle CSS rule");
    assert.match(toggleMatch[1], /border-radius:\s*6px;/);
    assert.doesNotMatch(toggleMatch[1], /999px/);
  });
});
