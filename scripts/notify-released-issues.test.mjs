import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReleaseComment,
  collectIssueNumbers,
  decideIssueAction,
  extractIssuesFromCommitMessage,
  extractIssuesFromReleaseBody,
  processIssues,
  releaseNotifyMarker,
} from "./notify-released-issues.mjs";

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    async json() {
      return body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

test("extractIssuesFromCommitMessage parses subject (issue #N) and ignores PR/external refs", () => {
  assert.deepEqual(
    extractIssuesFromCommitMessage("fix(interceptor): exclude DHCP broadcast (issue #12)"),
    [12],
  );
  assert.deepEqual(
    extractIssuesFromCommitMessage("fix(core): handle edge cases (Issue #18, #5) (#45)"),
    [5, 18],
  );
  assert.deepEqual(
    extractIssuesFromCommitMessage("feat(ui): polish buttons (#45)"),
    [],
  );
  assert.deepEqual(
    extractIssuesFromCommitMessage("fix(core): workaround basil00/WinDivert#320"),
    [],
  );
});

test("extractIssuesFromCommitMessage parses standard footer trailers and ignores prose hashes", () => {
  const msg = [
    "fix(interceptor): narrow DHCPv6 bypass",
    "",
    "See discussion about #99 in prose which is not a trailer.",
    "",
    "Refs #12",
    "Refs: #18, #4",
    "Fixes #7",
    "Closes: #9",
  ].join("\n");
  assert.deepEqual(extractIssuesFromCommitMessage(msg), [4, 7, 9, 12, 18]);
});

test("extractIssuesFromReleaseBody extracts only target repo issue URLs", () => {
  const body = [
    "- **DHCP fix** ([#12](https://github.com/lprensoft/antlane/issues/12))",
    "- **Multi** ([#25](https://github.com/LPRENSOFT/Antlane/issues/25))",
    "- Upstream [WinDivert#320](https://github.com/basil00/WinDivert/issues/320)",
    "- PR [#45](https://github.com/lprensoft/antlane/pull/45)",
    "- Bare prose #123 and #456",
  ].join("\n");
  assert.deepEqual(extractIssuesFromReleaseBody(body, "lprensoft/antlane"), [12, 25]);
});

test("collectIssueNumbers deduplicates and sorts ascending", () => {
  const nums = collectIssueNumbers({
    commitMessages: [
      "fix(a): one (issue #12)\n\nRefs #5",
      "fix(b): two\n\nRefs #12, #2",
    ],
    releaseBody: "See https://github.com/lprensoft/antlane/issues/9 and https://github.com/lprensoft/antlane/issues/5",
    repo: "lprensoft/antlane",
  });
  assert.deepEqual(nums, [2, 5, 9, 12]);
});

test("decideIssueAction handles all states and markers", () => {
  const markerComment = [{ body: `${releaseNotifyMarker("v1.7.2")}\nhello` }];
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open", pull_request: {} },
      comments: [],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "skip", reason: "pull_request" },
  );
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: markerComment,
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "skip", reason: "already_notified" },
  );
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "closed", state_reason: "not_planned" },
      comments: [],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "skip", reason: "closed_not_planned" },
  );
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "comment_and_close", willClose: true },
  );
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [],
      tag: "v1.7.2-beta.1",
      isPrerelease: true,
    }),
    { action: "comment_only", willClose: false },
  );
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "closed", state_reason: "completed" },
      comments: [],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "comment_only", willClose: false },
  );
});

test("processIssues comments and closes open issues on stable release, respects prerelease, markers, PRs, not_planned, closed, and 404", async () => {
  const calls = [];
  const fixtures = {
    1: { issue: { state: "open" }, comments: [] },
    2: { issue: { state: "open" }, comments: [{ body: `${releaseNotifyMarker("v1.7.2")}\nalready` }] },
    3: { issue: { state: "open", pull_request: { url: "https://example.com" } }, comments: [] },
    4: { issue: { state: "closed", state_reason: "not_planned" }, comments: [] },
    5: { issue: { state: "closed", state_reason: "completed" }, comments: [] },
    6: { status: 404 },
  };

  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const parsedBody = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body: parsedBody });

    const issueMatch = url.match(/\/issues\/(\d+)$/);
    if (method === "GET" && issueMatch) {
      const f = fixtures[issueMatch[1]];
      if (f?.status === 404) return jsonResponse({ message: "Not Found" }, { status: 404 });
      return jsonResponse(f.issue);
    }
    const commentsMatch = url.match(/\/issues\/(\d+)\/comments\?per_page=100$/);
    if (method === "GET" && commentsMatch) {
      return jsonResponse(fixtures[commentsMatch[1]].comments);
    }
    if (method === "POST" && url.endsWith("/comments")) {
      return jsonResponse({ id: 1 }, { status: 201 });
    }
    if (method === "PATCH" && issueMatch) {
      return jsonResponse({ state: "closed", state_reason: "completed" });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  const noopLogger = { log() {}, error() {} };
  const results = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
    isPrerelease: false,
    issueNumbers: [1, 2, 3, 4, 5, 6],
    fetchImpl,
    logger: noopLogger,
  });

  assert.deepEqual(
    results.map((r) => [r.issue, r.action]),
    [
      [1, "comment_and_close"],
      [2, "skip"],
      [3, "skip"],
      [4, "skip"],
      [5, "comment_only"],
      [6, "skip"],
    ],
  );

  const post1 = calls.find((c) => c.method === "POST" && c.url.endsWith("/issues/1/comments"));
  assert.ok(post1);
  assert.ok(post1.body.body.startsWith(releaseNotifyMarker("v1.7.2")));
  assert.ok(post1.body.body.includes("现自动关闭"));

  const patch1 = calls.find((c) => c.method === "PATCH" && c.url.endsWith("/issues/1"));
  assert.deepEqual(patch1.body, { state: "closed", state_reason: "completed" });

  const post5 = calls.find((c) => c.method === "POST" && c.url.endsWith("/issues/5/comments"));
  assert.ok(post5);
  assert.ok(post5.body.body.includes("已包含") === false);
  assert.ok(post5.body.body.includes("已在 **[Antlane v1.7.2]"));
  assert.equal(calls.find((c) => c.method === "PATCH" && c.url.endsWith("/issues/5")), undefined);

  // Pre-release check: open issue gets comment_only with no PATCH close
  const preCalls = [];
  const preFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    preCalls.push({ method, url, body: init.body ? JSON.parse(init.body) : undefined });
    if (method === "GET" && url.endsWith("/issues/10")) return jsonResponse({ state: "open" });
    if (method === "GET" && url.includes("/issues/10/comments")) return jsonResponse([]);
    if (method === "POST" && url.endsWith("/issues/10/comments")) return jsonResponse({ id: 2 }, { status: 201 });
    throw new Error(`Unexpected prerelease request: ${method} ${url}`);
  };
  const preRes = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2-beta.1",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2-beta.1",
    isPrerelease: true,
    issueNumbers: [10],
    fetchImpl: preFetch,
    logger: noopLogger,
  });
  assert.deepEqual(preRes, [{ issue: 10, action: "comment_only", willClose: false }]);
  assert.equal(preCalls.some((c) => c.method === "PATCH"), false);
  const prePost = preCalls.find((c) => c.method === "POST");
  assert.ok(prePost.body.body.includes("预发布版本"));
  assert.ok(prePost.body.body.includes("保持开启状态"));
});

test("processIssues follows pagination Link header for idempotency marker", async () => {
  const seenUrls = [];
  const fetchImpl = async (url, init = {}) => {
    seenUrls.push(`${init.method ?? "GET"} ${url}`);
    if (url.endsWith("/issues/7")) {
      return jsonResponse({ state: "open" });
    }
    if (url.endsWith("/issues/7/comments?per_page=100")) {
      return jsonResponse([{ body: "first page" }], {
        headers: {
          Link: '<https://api.github.com/repos/lprensoft/antlane/issues/7/comments?per_page=100&page=2>; rel="next"',
        },
      });
    }
    if (url.endsWith("page=2")) {
      return jsonResponse([{ body: `${releaseNotifyMarker("v1.7.2")}\nsecond page` }]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const results = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
    isPrerelease: false,
    issueNumbers: [7],
    fetchImpl,
    logger: { log() {}, error() {} },
  });

  assert.deepEqual(results, [{ issue: 7, action: "skip", reason: "already_notified" }]);
  assert.equal(seenUrls.some((u) => u.startsWith("POST ")), false);
  assert.equal(seenUrls.some((u) => u.startsWith("PATCH ")), false);
});

test("buildReleaseComment matches bilingual layout", () => {
  const body = buildReleaseComment({
    tag: "v1.8.0",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.8.0",
    isPrerelease: false,
    willClose: true,
  });
  assert.ok(body.startsWith("<!-- antlane-release-notify:v1.8.0 -->\n"));
  assert.ok(body.includes("\n---\n"));
  assert.ok(body.includes("**[Antlane v1.8.0](https://github.com/lprensoft/antlane/releases/tag/v1.8.0)**"));
});
