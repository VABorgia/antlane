import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pagePath = path.resolve(__dirname, "../src/pages/ProxiesPage.tsx");

test("ProxiesPage declares resolveDialerProxyLabel before dialerProxyOptions (no TDZ)", () => {
  const src = fs.readFileSync(pagePath, "utf8");
  const resolverIdx = src.indexOf("const resolveDialerProxyLabel = useCallback(");
  const optionsIdx = src.indexOf("const dialerProxyOptions = useMemo");
  assert.ok(resolverIdx > -1, "expected resolveDialerProxyLabel wrapped in useCallback");
  assert.ok(optionsIdx > -1, "expected dialerProxyOptions useMemo");
  assert.ok(
    resolverIdx < optionsIdx,
    `resolveDialerProxyLabel (idx ${resolverIdx}) must be declared before dialerProxyOptions (idx ${optionsIdx}) to avoid TDZ ReferenceError`,
  );

  // Confirm resolveDialerProxyLabel is included in dialerProxyOptions dependency array
  const optionsEnd = src.indexOf("const resetProxyForm", optionsIdx);
  assert.ok(optionsEnd > optionsIdx);
  const optionsBlock = src.slice(optionsIdx, optionsEnd);
  assert.ok(
    optionsBlock.includes("resolveDialerProxyLabel,"),
    "dialerProxyOptions dependency array should include resolveDialerProxyLabel",
  );
  assert.ok(
    !optionsBlock.includes("eslint-disable-next-line react-hooks/exhaustive-deps"),
    "eslint-disable workaround should be removed",
  );
  assert.ok(
    optionsBlock.includes('t("proxies.dialerProxyUnavailable"'),
    "unavailable saved dialer_proxy fallback option should still be added",
  );
});

test("ProxiesPage includes saved custom proxy groups in dialerProxyOptions even when core is stopped", () => {
  const src = fs.readFileSync(pagePath, "utf8");
  const optionsIdx = src.indexOf("const dialerProxyOptions = useMemo");
  const optionsEnd = src.indexOf("const groupMemberOptions = useMemo", optionsIdx);
  assert.ok(optionsIdx > -1 && optionsEnd > optionsIdx);
  const block = src.slice(optionsIdx, optionsEnd);
  assert.ok(
    block.includes("for (const g of customProxyGroups)"),
    "dialerProxyOptions must include saved customProxyGroups unconditionally (even when Mihomo is stopped)",
  );
  assert.ok(
    block.includes("!addedGroupNames.has(g.name)"),
    "dialerProxyOptions must deduplicate live Mihomo groups against saved customProxyGroups",
  );
});

test("ProxiesPage renders custom proxy groups management under external sub-tab with status badges", () => {
  const src = fs.readFileSync(pagePath, "utf8");
  assert.ok(src.includes('t("customGroups.title")'));
  assert.ok(src.includes('t("customGroups.degradedBadge")'));
  assert.ok(src.includes('t("customGroups.brokenBadge")'));
  assert.ok(src.includes('t("customGroups.privilegedBadge")'));
  assert.ok(src.includes("customProxyGroups={customProxyGroups}"));
  assert.ok(src.includes("api.saveCustomProxyGroup("));
  assert.ok(src.includes("api.deleteCustomProxyGroup("));
  // Ensure no new sub-tab was added
  assert.ok(!src.includes('"custom-groups"'));
});

test("i18n defines all customGroups keys symmetrically across all 4 locales", () => {
  const i18nSrc = fs.readFileSync(path.resolve(__dirname, "../src/i18n.ts"), "utf8");
  const keys = [
    "proxies.dialerProxyCustomGroupsGroup",
    "customGroups.title",
    "customGroups.typeSelect",
    "customGroups.typeFallback",
    "customGroups.typeUrlTest",
    "customGroups.degradedBadge",
    "customGroups.brokenBadge",
    "customGroups.privilegedBadge",
    "mihomoProxies.customGroupBadge",
  ];
  for (const key of keys) {
    const matches = i18nSrc.match(new RegExp(`"${key.replace(/\./g, "\\.")}":`, "g")) ?? [];
    assert.equal(matches.length, 4, `expected ${key} in all 4 locales, found ${matches.length}`);
  }
});

test("styles.css custom-group rules strictly follow rounded-rectangle geometry (no 999px pills)", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
  const start = css.indexOf(".custom-group-subtitle");
  assert.ok(start > -1, "expected .custom-group-* CSS rules");
  const section = css.slice(start);
  assert.ok(
    !section.includes("999px") && !section.includes("9999px"),
    "custom-group CSS must not use pill/capsule border-radius",
  );
});
