import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReleaseComment,
  decideIssueAction,
  extractActiveIssuesFromCommits,
  extractIssuesFromCommitMessage,
  extractIssuesFromReleaseBody,
  findReleaseNotifyComment,
  findUnlistedCommitIssues,
  processIssues,
  releaseNotifyMarker,
  selectPreviousPublishedReleaseTag,
} from "./notify-released-issues.mjs";

const BOT_USER = { login: "github-actions[bot]" };
const HUMAN_USER = { login: "some-user" };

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

test("extractActiveIssuesFromCommits cancels reverted commits and handles revert-of-revert", () => {
  const shaA = "1111111111111111111111111111111111111111";
  const shaB = "2222222222222222222222222222222222222222";
  const shaC = "3333333333333333333333333333333333333333";
  const shaD = "4444444444444444444444444444444444444444";

  // Simple revert removes #12 completely
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      { sha: shaA, message: "fix(ui): correct icon (issue #12)\n\nRefs #12" },
      {
        sha: shaB,
        message: `Revert "fix(ui): correct icon (issue #12)"\n\nThis reverts commit ${shaA}.`,
      },
    ]),
    [],
  );

  // Revert-of-revert restores #12
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      { sha: shaA, message: "fix(ui): correct icon (issue #12)" },
      {
        sha: shaB,
        message: `Revert "fix(ui): correct icon (issue #12)"\n\nThis reverts commit ${shaA}.`,
      },
      {
        sha: shaC,
        message: `Reapply "fix(ui): correct icon (issue #12)"\n\nThis reverts commit ${shaB}.`,
      },
    ]),
    [12],
  );

  // Bare Revert subject without SHA never contributes an issue ref
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      { sha: shaD, message: 'Revert "fix(ui): unrelated (issue #33)"' },
    ]),
    [],
  );

  // Merge commit revert cancels merged side commits
  const baseSha = "0000000000000000000000000000000000000000";
  const mergeSha = "5555555555555555555555555555555555555555";
  const revertMergeSha = "6666666666666666666666666666666666666666";
  const reapplyMergeSha = "7777777777777777777777777777777777777777";
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      { sha: baseSha, parents: [], message: "chore: base" },
      { sha: shaA, parents: [baseSha], message: "fix(ui): correct icon (issue #12)" },
      { sha: mergeSha, parents: [baseSha, shaA], message: "Merge branch 'fix/ui'" },
      {
        sha: revertMergeSha,
        parents: [mergeSha],
        message: `Revert "Merge branch 'fix/ui'"\n\nThis reverts commit ${mergeSha}.`,
      },
    ]),
    [],
  );

  // Reverting a merge-commit revert restores merged side commits
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      { sha: baseSha, parents: [], message: "chore: base" },
      { sha: shaA, parents: [baseSha], message: "fix(ui): correct icon (issue #12)" },
      { sha: mergeSha, parents: [baseSha, shaA], message: "Merge branch 'fix/ui'" },
      {
        sha: revertMergeSha,
        parents: [mergeSha],
        message: `Revert "Merge branch 'fix/ui'"\n\nThis reverts commit ${mergeSha}.`,
      },
      {
        sha: reapplyMergeSha,
        parents: [revertMergeSha],
        message: `Reapply "Merge branch 'fix/ui'"\n\nThis reverts commit ${revertMergeSha}.`,
      },
    ]),
    [12],
  );

  // Triple revert (A -> B reverts A -> C reverts B -> D reverts C) ends inactive
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      { sha: shaA, message: "fix(ui): correct icon (issue #12)" },
      { sha: shaB, message: `Revert A\n\nThis reverts commit ${shaA}.` },
      { sha: shaC, message: `Revert B\n\nThis reverts commit ${shaB}.` },
      { sha: shaD, message: `Revert C\n\nThis reverts commit ${shaC}.` },
    ]),
    [],
  );

  // Merge containing an already-reverted commit: reverting the merge must not resurrect the reverted commit
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      { sha: baseSha, parents: [], message: "chore: base" },
      { sha: shaA, parents: [baseSha], message: "fix(ui): correct icon (issue #12)" },
      { sha: shaB, parents: [shaA], message: `Revert A\n\nThis reverts commit ${shaA}.` },
      { sha: mergeSha, parents: [baseSha, shaB], message: "Merge branch 'fix/ui'" },
      {
        sha: revertMergeSha,
        parents: [mergeSha],
        message: `Revert merge\n\nThis reverts commit ${mergeSha}.`,
      },
    ]),
    [],
  );

  // Merge commit carrying its own issue ref: reverting the merge must cancel BOTH side and merge self-ref
  const mergeWithRefHistory = [
    { sha: baseSha, parents: [], message: "chore: base" },
    { sha: shaA, parents: [baseSha], message: "fix(ui): side branch (issue #12)" },
    { sha: mergeSha, parents: [baseSha, shaA], message: "Merge branch 'fix/ui' (issue #23)" },
  ];
  assert.deepEqual(extractActiveIssuesFromCommits(mergeWithRefHistory), [12, 23]);
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      ...mergeWithRefHistory,
      {
        sha: revertMergeSha,
        parents: [mergeSha],
        message: `Revert merge\n\nThis reverts commit ${mergeSha}.`,
      },
    ]),
    [],
  );
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      ...mergeWithRefHistory,
      {
        sha: revertMergeSha,
        parents: [mergeSha],
        message: `Revert merge\n\nThis reverts commit ${mergeSha}.`,
      },
      {
        sha: reapplyMergeSha,
        parents: [revertMergeSha],
        message: `Reapply merge\n\nThis reverts commit ${revertMergeSha}.`,
      },
    ]),
    [12, 23],
  );

  // Reverting a merge of a revert-only branch restores the originally reverted commit
  const revertOnlyBranchHistory = [
    { sha: baseSha, parents: [], message: "chore: base" },
    { sha: shaA, parents: [baseSha], message: "fix(ui): correct icon (issue #12)" },
    { sha: shaB, parents: [shaA], message: `Revert A\n\nThis reverts commit ${shaA}.` },
    { sha: mergeSha, parents: [shaA, shaB], message: "Merge branch 'revert-a'" },
  ];
  assert.deepEqual(extractActiveIssuesFromCommits(revertOnlyBranchHistory), []);
  assert.deepEqual(
    extractActiveIssuesFromCommits([
      ...revertOnlyBranchHistory,
      {
        sha: revertMergeSha,
        parents: [mergeSha],
        message: `Revert merge of revert-only branch\n\nThis reverts commit ${mergeSha}.`,
      },
    ]),
    [12],
  );

  assert.deepEqual(
    findUnlistedCommitIssues({
      commits: [
        { sha: shaA, message: "fix(ui): reverted (issue #12)" },
        {
          sha: shaB,
          message: `Revert "fix(ui): reverted (issue #12)"\n\nThis reverts commit ${shaA}.`,
        },
        { sha: shaC, message: "fix(core): missing from notes (issue #18)\n\nRefs #18" },
        { sha: shaD, message: "fix(core): listed in notes (issue #20)" },
      ],
      releaseIssueNumbers: [20],
    }),
    [18],
  );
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

test("findReleaseNotifyComment requires bot author and start-anchored marker", () => {
  const marker = releaseNotifyMarker("v1.7.2");
  const humanSpoof = { user: HUMAN_USER, body: `${marker}\nspoofed`, created_at: "2026-12-28T00:00:00Z" };
  const quotedByBot = { user: BOT_USER, body: `> ${marker}\nquoted`, created_at: "2026-12-28T00:00:00Z" };
  const midBodyByBot = { user: BOT_USER, body: `intro\n${marker}\nbody`, created_at: "2026-12-28T00:00:00Z" };
  const validBot = { user: BOT_USER, body: `${marker}\nreal`, created_at: "2026-12-28T01:00:00Z" };

  assert.equal(findReleaseNotifyComment([humanSpoof], "v1.7.2"), null);
  assert.equal(findReleaseNotifyComment([quotedByBot], "v1.7.2"), null);
  assert.equal(findReleaseNotifyComment([midBodyByBot], "v1.7.2"), null);
  assert.equal(findReleaseNotifyComment([humanSpoof, quotedByBot, validBot], "v1.7.2"), validBot);
});

test("decideIssueAction handles reopen, incomplete close, bot author, prerelease, and states", () => {
  const marker = releaseNotifyMarker("v1.7.2");
  const botComment = {
    user: BOT_USER,
    body: `${marker}\nhello`,
    created_at: "2026-12-28T10:00:00Z",
  };
  const humanSpoof = {
    user: HUMAN_USER,
    body: `${marker}\nspoof`,
    created_at: "2026-12-28T10:00:00Z",
  };

  // Human spoof ignored -> still comment_and_close
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [humanSpoof],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "comment_and_close", willClose: true },
  );

  // Bot comment present, issue still open, NO reopen event -> close_only (retry close!)
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [botComment],
      events: [{ event: "reopened", created_at: "2026-12-28T09:00:00Z" }],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "close_only", willClose: true },
  );

  // Bot comment present, issue reopened AFTER comment -> skip
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [botComment],
      events: [{ event: "reopened", created_at: "2026-12-28T11:00:00Z" }],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "skip", reason: "reopened_after_notify" },
  );

  // PR and not_planned skipped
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
      issue: { state: "closed", state_reason: "not_planned" },
      comments: [],
      tag: "v1.7.2",
      isPrerelease: false,
    }),
    { action: "skip", reason: "closed_not_planned" },
  );

  // Pre-release keeps open issue open
  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [],
      tag: "v1.7.2-beta.1",
      isPrerelease: true,
    }),
    { action: "comment_only", willClose: false },
  );
});

test("processIssues closes before commenting and recovers cleanly from transient 503 on PATCH or POST", async () => {
  const noopLogger = { log() {}, error() {} };

  // Case A: PATCH returns 503 -> NO comment posted -> rerun succeeds (PATCH then POST).
  let patchFails = true;
  const callsA = [];
  const fetchA = async (url, init = {}) => {
    const method = init.method ?? "GET";
    callsA.push(`${method} ${url}`);
    if (method === "GET" && url.endsWith("/issues/1")) return jsonResponse({ state: "open" });
    if (method === "GET" && url.includes("/issues/1/comments")) return jsonResponse([]);
    if (method === "GET" && url.includes("/issues/1/events")) return jsonResponse([]);
    if (method === "PATCH" && url.endsWith("/issues/1")) {
      if (patchFails) return jsonResponse({ message: "Service Unavailable" }, { status: 503 });
      return jsonResponse({ state: "closed", state_reason: "completed" });
    }
    if (method === "POST" && url.endsWith("/issues/1/comments")) {
      return jsonResponse({ id: 1 }, { status: 201 });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  await assert.rejects(() =>
    processIssues({
      repo: "lprensoft/antlane",
      token: "test-token",
      tag: "v1.7.2",
      releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
      isPrerelease: false,
      issueNumbers: [1],
      fetchImpl: fetchA,
      logger: noopLogger,
    }),
  );
  assert.equal(callsA.some((c) => c.startsWith("POST ")), false);

  patchFails = false;
  callsA.length = 0;
  const rerunA = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
    isPrerelease: false,
    issueNumbers: [1],
    fetchImpl: fetchA,
    logger: noopLogger,
  });
  assert.deepEqual(rerunA, [{ issue: 1, action: "comment_and_close", willClose: true }]);
  const patchIdx = callsA.findIndex((c) => c.startsWith("PATCH "));
  const postIdx = callsA.findIndex((c) => c.startsWith("POST "));
  assert.ok(patchIdx !== -1 && postIdx !== -1 && patchIdx < postIdx);

  // Case B: PATCH succeeds, POST returns 503 -> rerun sees closed without marker -> POST only.
  let postFails = true;
  let stateB = "open";
  const callsB = [];
  const fetchB = async (url, init = {}) => {
    const method = init.method ?? "GET";
    callsB.push(`${method} ${url}`);
    if (method === "GET" && url.endsWith("/issues/2")) return jsonResponse({ state: stateB });
    if (method === "GET" && url.includes("/issues/2/comments")) return jsonResponse([]);
    if (method === "GET" && url.includes("/issues/2/events")) return jsonResponse([]);
    if (method === "PATCH" && url.endsWith("/issues/2")) {
      stateB = "closed";
      return jsonResponse({ state: "closed", state_reason: "completed" });
    }
    if (method === "POST" && url.endsWith("/issues/2/comments")) {
      if (postFails) return jsonResponse({ message: "Service Unavailable" }, { status: 503 });
      return jsonResponse({ id: 2 }, { status: 201 });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  await assert.rejects(() =>
    processIssues({
      repo: "lprensoft/antlane",
      token: "test-token",
      tag: "v1.7.2",
      releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
      isPrerelease: false,
      issueNumbers: [2],
      fetchImpl: fetchB,
      logger: noopLogger,
    }),
  );
  assert.equal(stateB, "closed");

  postFails = false;
  callsB.length = 0;
  const rerunB = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
    isPrerelease: false,
    issueNumbers: [2],
    fetchImpl: fetchB,
    logger: noopLogger,
  });
  assert.deepEqual(rerunB, [{ issue: 2, action: "comment_only", willClose: false }]);
  assert.equal(callsB.some((c) => c.startsWith("PATCH ")), false);
  assert.equal(callsB.some((c) => c.startsWith("POST ")), true);
});

test("processIssues handles close_only retry and respects reopened_after_notify events", async () => {
  const marker = releaseNotifyMarker("v1.7.2");
  const botComment = {
    user: BOT_USER,
    body: `${marker}\npreviously posted`,
    created_at: "2026-12-28T10:00:00Z",
  };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.endsWith("/issues/11") && method === "GET") return jsonResponse({ state: "open" });
    if (url.includes("/issues/11/comments")) return jsonResponse([botComment]);
    if (url.includes("/issues/11/events")) return jsonResponse([]);
    if (url.endsWith("/issues/11") && method === "PATCH") {
      return jsonResponse({ state: "closed", state_reason: "completed" });
    }
    if (url.endsWith("/issues/12") && method === "GET") return jsonResponse({ state: "open" });
    if (url.includes("/issues/12/comments")) return jsonResponse([botComment]);
    if (url.includes("/issues/12/events")) {
      return jsonResponse([{ event: "reopened", created_at: "2026-12-28T12:00:00Z" }]);
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  const results = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
    isPrerelease: false,
    issueNumbers: [11, 12],
    fetchImpl,
    logger: { log() {}, error() {} },
  });

  assert.deepEqual(results, [
    { issue: 11, action: "close_only", willClose: true },
    { issue: 12, action: "skip", reason: "reopened_after_notify" },
  ]);
  assert.equal(calls.some((c) => c.startsWith("POST ")), false);
  assert.equal(calls.some((c) => c === "PATCH https://api.github.com/repos/lprensoft/antlane/issues/11"), true);
  assert.equal(calls.some((c) => c === "PATCH https://api.github.com/repos/lprensoft/antlane/issues/12"), false);
});

test("processIssues does not re-close issue reopened after bot close when comment POST failed", async () => {
  const releasePublishedAt = "2026-12-29T00:00:00Z";
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url}`);
    // Issue #21: bot closed after publish, comment failed (no bot comment), user reopened -> MUST skip.
    if (url.endsWith("/issues/21") && method === "GET") return jsonResponse({ state: "open" });
    if (url.includes("/issues/21/comments")) return jsonResponse([]);
    if (url.includes("/issues/21/events")) {
      return jsonResponse([
        { event: "closed", actor: BOT_USER, created_at: "2026-12-29T00:01:00Z" },
        { event: "reopened", actor: HUMAN_USER, created_at: "2026-12-29T00:05:00Z" },
      ]);
    }
    // Issue #22: bot closed & user reopened in an EARLIER release (< releasePublishedAt) -> MUST close & comment.
    if (url.endsWith("/issues/22") && method === "GET") return jsonResponse({ state: "open" });
    if (url.includes("/issues/22/comments")) return jsonResponse([]);
    if (url.includes("/issues/22/events")) {
      return jsonResponse([
        { event: "closed", actor: BOT_USER, created_at: "2026-12-27T00:01:00Z" },
        { event: "reopened", actor: HUMAN_USER, created_at: "2026-12-27T00:05:00Z" },
      ]);
    }
    if (url.endsWith("/issues/22") && method === "PATCH") {
      return jsonResponse({ state: "closed", state_reason: "completed" });
    }
    if (url.endsWith("/issues/22/comments") && method === "POST") {
      return jsonResponse({ id: 22 }, { status: 201 });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  const results = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
    isPrerelease: false,
    releasePublishedAt,
    issueNumbers: [21, 22],
    fetchImpl,
    logger: { log() {}, error() {} },
  });

  assert.deepEqual(results, [
    { issue: 21, action: "skip", reason: "reopened_after_bot_close" },
    { issue: 22, action: "comment_and_close", willClose: true },
  ]);
  assert.equal(calls.some((c) => c === "PATCH https://api.github.com/repos/lprensoft/antlane/issues/21"), false);
  assert.equal(calls.some((c) => c === "POST https://api.github.com/repos/lprensoft/antlane/issues/21/comments"), false);
});

test("processIssues follows pagination Link header and skips 404 and closed bot-notified issues", async () => {
  const seenUrls = [];
  const fetchImpl = async (url, init = {}) => {
    seenUrls.push(`${init.method ?? "GET"} ${url}`);
    if (url.endsWith("/issues/7")) {
      return jsonResponse({ state: "closed", state_reason: "completed" });
    }
    if (url.endsWith("/issues/7/comments?per_page=100")) {
      return jsonResponse([{ user: HUMAN_USER, body: "first page" }], {
        headers: {
          Link: '<https://api.github.com/repos/lprensoft/antlane/issues/7/comments?per_page=100&page=2>; rel="next"',
        },
      });
    }
    if (url.endsWith("page=2")) {
      return jsonResponse([{ user: BOT_USER, body: `${releaseNotifyMarker("v1.7.2")}\nsecond page` }]);
    }
    if (url.endsWith("/issues/404")) {
      return jsonResponse({ message: "Not Found" }, { status: 404 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const results = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.7.2",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.7.2",
    isPrerelease: false,
    issueNumbers: [7, 404],
    fetchImpl,
    logger: { log() {}, error() {} },
  });

  assert.deepEqual(results, [
    { issue: 7, action: "skip", reason: "already_notified" },
    { issue: 404, action: "skip", reason: "not_found" },
  ]);
  assert.equal(seenUrls.some((u) => u.startsWith("POST ")), false);
  assert.equal(seenUrls.some((u) => u.startsWith("PATCH ")), false);
});

test("selectPreviousPublishedReleaseTag ignores drafts, prereleases (when stable), and unreachable tags", () => {
  const releases = [
    { tag_name: "v1.7.2", draft: false, prerelease: false, published_at: "2026-12-29T00:00:00Z" },
    { tag_name: "v1.7.1-draft", draft: true, prerelease: false, published_at: "2026-12-28T12:00:00Z" },
    { tag_name: "v1.7.2-beta.1", draft: false, prerelease: true, published_at: "2026-12-28T18:00:00Z" },
    { tag_name: "v1.7.0", draft: false, prerelease: false, published_at: "2026-12-27T00:00:00Z" },
    { tag_name: "v1.6.2", draft: false, prerelease: false, published_at: "2026-12-26T00:00:00Z" },
    { tag_name: "v1.9.9-orphan", draft: false, prerelease: false, published_at: "2026-12-28T20:00:00Z" },
  ];
  const reachable = new Set(["v1.7.2-beta.1", "v1.7.0", "v1.6.2"]);
  const distances = { "v1.7.2-beta.1": 2, "v1.7.0": 5, "v1.6.2": 15 };

  // Stable release skips draft, prerelease, and unreachable tag -> picks closest stable v1.7.0
  assert.equal(
    selectPreviousPublishedReleaseTag({
      releases,
      currentTag: "v1.7.2",
      isPrerelease: false,
      isAncestorTag: (t) => reachable.has(t),
      commitDistance: (t) => distances[t],
    }),
    "v1.7.0",
  );

  // Pre-release includes prerelease -> picks closest v1.7.2-beta.1
  assert.equal(
    selectPreviousPublishedReleaseTag({
      releases,
      currentTag: "v1.7.2-beta.2",
      isPrerelease: true,
      isAncestorTag: (t) => reachable.has(t),
      commitDistance: (t) => distances[t],
    }),
    "v1.7.2-beta.1",
  );

  // No reachable previous published release -> returns null (never full-history fallback)
  assert.equal(
    selectPreviousPublishedReleaseTag({
      releases: [{ tag_name: "v1.7.2", draft: false, prerelease: false }],
      currentTag: "v1.7.2",
      isPrerelease: false,
      isAncestorTag: () => false,
      commitDistance: () => 0,
    }),
    null,
  );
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

test("autoClose=false posts bilingual comments without closing or fetching events", async () => {
  const marker = releaseNotifyMarker("v1.8.1");
  const botComment = {
    user: BOT_USER,
    body: `${marker}\nnotified`,
    created_at: "2026-12-30T10:00:00Z",
  };

  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [],
      tag: "v1.8.1",
      isPrerelease: false,
      autoClose: false,
    }),
    { action: "comment_only", willClose: false },
  );

  assert.deepEqual(
    decideIssueAction({
      issue: { state: "open" },
      comments: [botComment],
      tag: "v1.8.1",
      isPrerelease: false,
      autoClose: false,
    }),
    { action: "skip", reason: "already_notified" },
  );

  const stableComment = buildReleaseComment({
    tag: "v1.8.1",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.8.1",
    isPrerelease: false,
    willClose: false,
    autoClose: false,
  });
  assert.ok(stableComment.startsWith(`${marker}\n`));
  assert.ok(stableComment.includes("\n---\n"));
  assert.ok(!stableComment.includes("自动关闭"));
  assert.ok(!stableComment.includes("重新打开"));
  assert.ok(!stableComment.includes("closed automatically"));
  assert.ok(!stableComment.includes("reopen"));

  const preComment = buildReleaseComment({
    tag: "v1.8.1-beta.1",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.8.1-beta.1",
    isPrerelease: true,
    willClose: false,
    autoClose: false,
  });
  assert.ok(!preComment.includes("自动关闭"));
  assert.ok(!preComment.includes("closed automatically"));
  assert.ok(!preComment.includes("保持开启状态"));
  assert.ok(!preComment.includes("remain open"));

  const preCalls = [];
  const preFetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    preCalls.push({ method, url, body: init.body ? JSON.parse(init.body) : null });
    if (method === "GET" && url.endsWith("/issues/15")) {
      return jsonResponse({ state: "closed", state_reason: "completed" });
    }
    if (method === "GET" && url.includes("/issues/15/comments")) {
      return jsonResponse([]);
    }
    if (method === "POST" && url.endsWith("/issues/15/comments")) {
      return jsonResponse({ id: 2 }, { status: 201 });
    }
    throw new Error(`Unexpected call: ${method} ${url}`);
  };
  const preResults = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.8.1-beta.1",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.8.1-beta.1",
    isPrerelease: true,
    autoClose: false,
    issueNumbers: [15],
    fetchImpl: preFetchImpl,
    logger: { log() {}, error() {} },
  });
  assert.deepEqual(preResults, [{ issue: 15, action: "comment_only", willClose: false }]);
  assert.equal(preCalls.filter((c) => c.method === "POST").length, 1);
  assert.equal(preCalls.filter((c) => c.method === "POST")[0].body.body, preComment);

  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : null });
    if (method === "GET" && url.endsWith("/issues/12")) {
      return jsonResponse({ state: "open" });
    }
    if (method === "GET" && url.includes("/issues/12/comments")) {
      return jsonResponse([]);
    }
    if (method === "POST" && url.endsWith("/issues/12/comments")) {
      return jsonResponse({ id: 1 }, { status: 201 });
    }
    throw new Error(`Unexpected call: ${method} ${url}`);
  };

  const results = await processIssues({
    repo: "lprensoft/antlane",
    token: "test-token",
    tag: "v1.8.1",
    releaseUrl: "https://github.com/lprensoft/antlane/releases/tag/v1.8.1",
    isPrerelease: false,
    autoClose: false,
    issueNumbers: [12],
    fetchImpl,
    logger: { log() {}, error() {} },
  });

  assert.deepEqual(results, [{ issue: 12, action: "comment_only", willClose: false }]);
  assert.ok(!calls.some((c) => c.method === "PATCH"), "must not PATCH close when autoClose=false");
  assert.ok(!calls.some((c) => c.url.includes("/events")), "must not fetch /events when autoClose=false");
  const postCalls = calls.filter((c) => c.method === "POST");
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].body.body, stableComment);
});
