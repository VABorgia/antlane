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
