import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_BOT_LOGINS = ["github-actions[bot]"];

const TAG_REGEX = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const SUBJECT_ISSUE_GROUP_REGEX = /\(issue\s+(#\d+(?:\s*,\s*#\d+)*)\)/gi;
const TRAILER_ISSUE_LINE_REGEX =
  /^\s*(?:Refs|Ref|Fixes|Fix|Closes|Close|Resolves|Resolve):?\s+(#\d+(?:\s*,\s*#\d+)*)\s*$/i;
const HASH_NUMBER_REGEX = /#(\d+)/g;
const REVERT_COMMIT_SHA_REGEX = /This reverts commit ([0-9a-f]{7,40})\.?/gi;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function addPositiveInt(target, raw) {
  const num = Number.parseInt(raw, 10);
  if (Number.isSafeInteger(num) && num > 0) {
    target.add(num);
  }
}

export function extractIssuesFromCommitMessage(message) {
  const found = new Set();
  if (!message || typeof message !== "string") {
    return [];
  }
  const lines = message.split(/\r?\n/);
  const subject = lines[0] ?? "";

  for (const match of subject.matchAll(SUBJECT_ISSUE_GROUP_REGEX)) {
    for (const numMatch of match[1].matchAll(HASH_NUMBER_REGEX)) {
      addPositiveInt(found, numMatch[1]);
    }
  }

  for (let i = 1; i < lines.length; i += 1) {
    const lineMatch = lines[i].match(TRAILER_ISSUE_LINE_REGEX);
    if (!lineMatch) {
      continue;
    }
    for (const numMatch of lineMatch[1].matchAll(HASH_NUMBER_REGEX)) {
      addPositiveInt(found, numMatch[1]);
    }
  }

  return [...found].sort((a, b) => a - b);
}

export function extractRevertedShas(message) {
  if (!message || typeof message !== "string") {
    return [];
  }
  const shas = [];
  for (const match of message.matchAll(REVERT_COMMIT_SHA_REGEX)) {
    shas.push(match[1].toLowerCase());
  }
  return shas;
}

function findCommitBySha(commits, targetSha) {
  const needle = targetSha.toLowerCase();
  return commits.find((c) => c.sha.toLowerCase() === needle || c.sha.toLowerCase().startsWith(needle));
}

function normalizeParents(parents) {
  if (!Array.isArray(parents)) {
    return [];
  }
  return parents
    .filter((p) => typeof p === "string" && p.trim().length > 0)
    .map((p) => p.trim().toLowerCase());
}

function collectReachableInMap(startShas, commitMap, stopSet = new Set()) {
  const visited = new Set();
  const queue = [];
  for (const raw of startShas) {
    const start = raw.toLowerCase();
    if (!stopSet.has(start) && commitMap.has(start) && !visited.has(start)) {
      visited.add(start);
      queue.push(start);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift();
    const commit = commitMap.get(current);
    const parents = normalizeParents(commit?.parents);
    for (const parent of parents) {
      if (!stopSet.has(parent) && commitMap.has(parent) && !visited.has(parent)) {
        visited.add(parent);
        queue.push(parent);
      }
    }
  }
  return visited;
}

function collectMergedSideCommits(mergeCommit, commitMap) {
  const parents = normalizeParents(mergeCommit?.parents);
  if (parents.length < 2) {
    return [mergeCommit.sha.toLowerCase()];
  }
  const firstParentReachable = collectReachableInMap([parents[0]], commitMap);
  const sideCommits = collectReachableInMap(parents.slice(1), commitMap, firstParentReachable);
  return [mergeCommit.sha.toLowerCase(), ...sideCommits];
}

function addDelta(targetMap, deltaMap, sign = 1) {
  if (!deltaMap) {
    return;
  }
  for (const [sha, count] of deltaMap.entries()) {
    const next = (targetMap.get(sha) ?? 0) + sign * count;
    if (next === 0) {
      targetMap.delete(sha);
    } else {
      targetMap.set(sha, next);
    }
  }
}

/**
 * Computes active (non-reverted) issue numbers from commits ordered oldest-to-newest.
 * Each commit is `{ sha, parents?, message }`. Models each commit's effect as a signed
 * delta map so merge self-refs, reverts of revert-only branches, and arbitrary N-level
 * chained reverts cancel and restore cleanly.
 */
export function extractActiveIssuesFromCommits(commits = []) {
  const commitMap = new Map();
  const ownDelta = new Map();
  const revertUnitDelta = new Map();
  const total = new Map();

  for (const commit of commits) {
    if (!commit || typeof commit.sha !== "string" || !commit.sha) {
      continue;
    }
    const sha = commit.sha.toLowerCase();
    commitMap.set(sha, commit);
    const revertedShas = extractRevertedShas(commit.message);
    if (revertedShas.length > 0) {
      const delta = new Map();
      for (const ref of revertedShas) {
        const target = findCommitBySha([...commitMap.values()], ref);
        if (!target) {
          continue;
        }
        addDelta(delta, revertUnitDelta.get(target.sha.toLowerCase()), -1);
      }
      ownDelta.set(sha, delta);
      revertUnitDelta.set(sha, delta);
      addDelta(total, delta, 1);
    } else {
      const delta = new Map([[sha, 1]]);
      ownDelta.set(sha, delta);
      addDelta(total, delta, 1);

      const parents = normalizeParents(commit.parents);
      if (parents.length >= 2) {
        const unit = new Map([[sha, 1]]);
        const mergedShas = collectMergedSideCommits(commit, commitMap);
        for (const sideSha of mergedShas) {
          if (sideSha === sha) {
            continue;
          }
          addDelta(unit, ownDelta.get(sideSha), 1);
        }
        revertUnitDelta.set(sha, unit);
      } else {
        revertUnitDelta.set(sha, delta);
      }
    }
  }

  const found = new Set();
  for (const [sha, count] of total.entries()) {
    if (count <= 0) {
      continue;
    }
    const commit = commitMap.get(sha);
    if (!commit) {
      continue;
    }
    // Skip bare revert commits lacking a SHA body so they never falsely contribute an issue ref.
    if (/^\s*Revert\b/i.test((commit.message ?? "").split(/\r?\n/)[0] ?? "")) {
      continue;
    }
    for (const num of extractIssuesFromCommitMessage(commit.message)) {
      found.add(num);
    }
  }

  return [...found].sort((a, b) => a - b);
}

export function extractIssuesFromReleaseBody(body, repo) {
  const found = new Set();
  if (!body || typeof body !== "string" || !repo || typeof repo !== "string") {
    return [];
  }
  const escapedRepo = escapeRegex(repo.trim());
  const urlRegex = new RegExp(
    `https://github\\.com/${escapedRepo}/issues/(\\d+)(?![0-9])`,
    "gi",
  );
  for (const match of body.matchAll(urlRegex)) {
    addPositiveInt(found, match[1]);
  }
  return [...found].sort((a, b) => a - b);
}

export function findUnlistedCommitIssues({ commits = [], releaseIssueNumbers = [] }) {
  const listed = new Set(releaseIssueNumbers);
  return extractActiveIssuesFromCommits(commits).filter((num) => !listed.has(num));
}

export function releaseNotifyMarker(tag) {
  return `<!-- antlane-release-notify:${tag} -->`;
}

export function findReleaseNotifyComment(
  comments,
  tag,
  allowedBotLogins = DEFAULT_BOT_LOGINS,
) {
  if (!Array.isArray(comments)) {
    return null;
  }
  const allowed = new Set(allowedBotLogins.map((login) => login.toLowerCase()));
  const marker = releaseNotifyMarker(tag);
  for (const comment of comments) {
    const login = (comment?.user?.login ?? "").toLowerCase();
    if (!allowed.has(login)) {
      continue;
    }
    const body = comment?.body;
    if (typeof body !== "string") {
      continue;
    }
    if (body === marker || body.startsWith(`${marker}\n`) || body.startsWith(`${marker}\r\n`)) {
      return comment;
    }
  }
  return null;
}

export function hasReleaseNotifyMarker(
  comments,
  tag,
  allowedBotLogins = DEFAULT_BOT_LOGINS,
) {
  return findReleaseNotifyComment(comments, tag, allowedBotLogins) !== null;
}

export function buildReleaseComment({
  tag,
  releaseUrl,
  isPrerelease,
  willClose,
  autoClose = true,
}) {
  const marker = releaseNotifyMarker(tag);
  const link = `**[Antlane ${tag}](${releaseUrl})**`;

  if (isPrerelease) {
    if (!autoClose) {
      return [
        marker,
        `该问题相关的改动已包含在预发布版本 ${link} 中。欢迎先行下载验证；此 Issue 将保持开启状态，欢迎留言反馈验证结果。`,
        "",
        "---",
        "",
        `Changes related to this issue are now included in pre-release ${link}. Feel free to test it early; this issue will remain open for your verification feedback.`,
      ].join("\n");
    }
    return [
      marker,
      `该问题相关的改动已包含在预发布版本 ${link} 中。欢迎先行下载验证；此 Issue 将保持开启状态，待正式版发布后再自动关闭。`,
      "",
      "---",
      "",
      `Changes related to this issue are now included in pre-release ${link}. Feel free to test it early; this issue will remain open and be closed automatically once the stable release is published.`,
    ].join("\n");
  }

  if (willClose) {
    return [
      marker,
      `该问题已在 ${link} 中发布，现自动关闭。请升级至最新版本验证；若仍有复现，欢迎随时留言或重新打开。`,
      "",
      "---",
      "",
      `This issue has been included in ${link} and is now closed automatically. Please upgrade to the latest release to verify, and feel free to comment or reopen if the problem persists.`,
    ].join("\n");
  }

  if (!autoClose) {
    return [
      marker,
      `该问题相关的改动已在 ${link} 中发布。请升级至最新版本验证，欢迎留言反馈验证结果或问题状态。`,
      "",
      "---",
      "",
      `Changes related to this issue have been published in ${link}. Please upgrade to the latest release to verify, and feel free to share your feedback.`,
    ].join("\n");
  }

  return [
    marker,
    `该问题相关的改动已在 ${link} 中发布。请升级至最新版本验证；若仍有复现，欢迎随时留言或重新打开。`,
    "",
    "---",
    "",
    `Changes related to this issue have been published in ${link}. Please upgrade to the latest release to verify, and feel free to comment or reopen if the problem persists.`,
  ].join("\n");
}

function wasReopenedAfterComment(events, botComment) {
  if (!Array.isArray(events)) {
    return false;
  }
  const commentTs = Date.parse(botComment?.created_at ?? "");
  for (const ev of events) {
    if (ev?.event !== "reopened") {
      continue;
    }
    const eventTs = Date.parse(ev?.created_at ?? "");
    // Be conservative: if either timestamp is missing/invalid, assume user reopened so we never re-close.
    if (Number.isNaN(commentTs) || Number.isNaN(eventTs) || eventTs >= commentTs) {
      return true;
    }
  }
  return false;
}

function wasClosedByBotAndReopenedSince(
  events,
  sinceIso,
  allowedBotLogins = DEFAULT_BOT_LOGINS,
) {
  if (!Array.isArray(events) || !sinceIso) {
    return false;
  }
  const sinceTs = Date.parse(sinceIso);
  if (Number.isNaN(sinceTs)) {
    return false;
  }
  const allowed = new Set(allowedBotLogins.map((login) => login.toLowerCase()));
  let earliestBotCloseTs = null;
  let sawBotCloseWithInvalidTs = false;
  for (const ev of events) {
    if (ev?.event !== "closed") {
      continue;
    }
    const actorLogin = (ev?.actor?.login ?? "").toLowerCase();
    if (!allowed.has(actorLogin)) {
      continue;
    }
    const ts = Date.parse(ev?.created_at ?? "");
    if (Number.isNaN(ts)) {
      sawBotCloseWithInvalidTs = true;
    } else if (ts >= sinceTs) {
      earliestBotCloseTs =
        earliestBotCloseTs === null ? ts : Math.min(earliestBotCloseTs, ts);
    }
  }
  if (earliestBotCloseTs === null && !sawBotCloseWithInvalidTs) {
    return false;
  }
  for (const ev of events) {
    if (ev?.event !== "reopened") {
      continue;
    }
    const reopenTs = Date.parse(ev?.created_at ?? "");
    if (sawBotCloseWithInvalidTs || Number.isNaN(reopenTs) || reopenTs >= earliestBotCloseTs) {
      return true;
    }
  }
  return false;
}

export function decideIssueAction({
  issue,
  comments,
  events = [],
  tag,
  isPrerelease,
  autoClose = true,
  releasePublishedAt = "",
  allowedBotLogins = DEFAULT_BOT_LOGINS,
}) {
  if (issue?.pull_request) {
    return { action: "skip", reason: "pull_request" };
  }
  if (issue?.state === "closed" && issue?.state_reason === "not_planned") {
    return { action: "skip", reason: "closed_not_planned" };
  }

  const botComment = findReleaseNotifyComment(comments, tag, allowedBotLogins);
  if (botComment) {
    if (issue?.state === "open" && !isPrerelease && autoClose) {
      if (
        wasReopenedAfterComment(events, botComment) ||
        wasClosedByBotAndReopenedSince(events, releasePublishedAt, allowedBotLogins)
      ) {
        return { action: "skip", reason: "reopened_after_notify" };
      }
      return { action: "close_only", willClose: true };
    }
    return { action: "skip", reason: "already_notified" };
  }

  if (issue?.state === "open") {
    if (isPrerelease || !autoClose) {
      return { action: "comment_only", willClose: false };
    }
    if (wasClosedByBotAndReopenedSince(events, releasePublishedAt, allowedBotLogins)) {
      return { action: "skip", reason: "reopened_after_bot_close" };
    }
    return { action: "comment_and_close", willClose: true };
  }
  if (issue?.state === "closed") {
    return { action: "comment_only", willClose: false };
  }
  return { action: "skip", reason: "unknown_state" };
}

function parseNextLink(linkHeader) {
  if (!linkHeader || typeof linkHeader !== "string") {
    return null;
  }
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/i);
    if (match) {
      return match[1];
    }
  }
  return null;
}

function githubHeaders(token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "antlane-release-notifier",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchPaginatedJson({ url, token, fetchImpl, label }) {
  const items = [];
  let nextUrl = url;
  while (nextUrl) {
    const res = await fetchImpl(nextUrl, {
      method: "GET",
      headers: githubHeaders(token),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`GET ${label} failed (${res.status}): ${detail}`);
    }
    const page = await res.json();
    if (Array.isArray(page)) {
      items.push(...page);
    }
    nextUrl = parseNextLink(res.headers?.get?.("link"));
  }
  return items;
}

export async function fetchPublishedReleases({ repo, token, fetchImpl = globalThis.fetch }) {
  const releases = await fetchPaginatedJson({
    url: `https://api.github.com/repos/${repo}/releases?per_page=100`,
    token,
    fetchImpl,
    label: "releases",
  });
  return releases.filter((r) => r && !r.draft && typeof r.tag_name === "string" && r.tag_name);
}

function defaultIsAncestorTag(candidateTag, currentTag, cwd) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${candidateTag}^{commit}`], {
      cwd,
      stdio: ["ignore", "ignore", "ignore"],
    });
  } catch {
    return false;
  }
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", candidateTag, `${currentTag}^`], {
      cwd,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function defaultCommitDistance(candidateTag, currentTag, cwd) {
  const raw = execFileSync("git", ["rev-list", "--count", `${candidateTag}..${currentTag}`], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const count = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`Invalid commit count '${raw}' for ${candidateTag}..${currentTag}`);
  }
  return count;
}

export function selectPreviousPublishedReleaseTag({
  releases = [],
  currentTag,
  isPrerelease = false,
  cwd = process.cwd(),
  isAncestorTag = (candidate) => defaultIsAncestorTag(candidate, currentTag, cwd),
  commitDistance = (candidate) => defaultCommitDistance(candidate, currentTag, cwd),
}) {
  const candidates = [];
  for (const rel of releases) {
    if (!rel || rel.draft || !rel.tag_name || rel.tag_name === currentTag) {
      continue;
    }
    if (!isPrerelease && rel.prerelease) {
      continue;
    }
    if (!isAncestorTag(rel.tag_name)) {
      continue;
    }
    const distance = commitDistance(rel.tag_name);
    const publishedTs = Date.parse(rel.published_at ?? rel.created_at ?? "") || 0;
    candidates.push({ tag: rel.tag_name, distance, publishedTs });
  }
  if (candidates.length === 0) {
    return null;
  }
  candidates.sort((a, b) => {
    if (a.distance !== b.distance) {
      return a.distance - b.distance;
    }
    return b.publishedTs - a.publishedTs;
  });
  return candidates[0].tag;
}

export function readCommitsInRange({ prevTag, tag, cwd = process.cwd() }) {
  if (!prevTag) {
    throw new Error("readCommitsInRange requires a non-empty prevTag");
  }
  const output = execFileSync(
    "git",
    ["log", "--reverse", "--format=%H%x1f%P%x1f%B%x1e", `${prevTag}..${tag}`],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  return output
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const firstSep = entry.indexOf("\x1f");
      if (firstSep === -1) {
        return { sha: "", parents: [], message: entry.trim() };
      }
      const secondSep = entry.indexOf("\x1f", firstSep + 1);
      if (secondSep === -1) {
        return {
          sha: entry.slice(0, firstSep).trim(),
          parents: [],
          message: entry.slice(firstSep + 1).trim(),
        };
      }
      const rawParents = entry.slice(firstSep + 1, secondSep).trim();
      return {
        sha: entry.slice(0, firstSep).trim(),
        parents: rawParents ? rawParents.split(/\s+/).filter(Boolean) : [],
        message: entry.slice(secondSep + 1).trim(),
      };
    });
}

export async function processIssues({
  repo,
  token,
  tag,
  releaseUrl,
  isPrerelease,
  autoClose = true,
  releasePublishedAt = "",
  issueNumbers,
  dryRun = false,
  allowedBotLogins = DEFAULT_BOT_LOGINS,
  fetchImpl = globalThis.fetch,
  logger = console,
}) {
  const results = [];
  const errors = [];

  for (const num of issueNumbers) {
    try {
      const issueUrl = `https://api.github.com/repos/${repo}/issues/${num}`;
      const issueRes = await fetchImpl(issueUrl, {
        method: "GET",
        headers: githubHeaders(token),
      });
      if (issueRes.status === 404) {
        logger.log(`Issue #${num}: not found (404), skipping.`);
        results.push({ issue: num, action: "skip", reason: "not_found" });
        continue;
      }
      if (!issueRes.ok) {
        const detail = await issueRes.text().catch(() => "");
        throw new Error(`GET issue failed (${issueRes.status}): ${detail}`);
      }
      const issue = await issueRes.json();
      const comments = issue.pull_request
        ? []
        : await fetchPaginatedJson({
            url: `https://api.github.com/repos/${repo}/issues/${num}/comments?per_page=100`,
            token,
            fetchImpl,
            label: `comments for #${num}`,
          });

      const needsEvents =
        !issue.pull_request && issue.state === "open" && !isPrerelease && autoClose;
      const events = needsEvents
        ? await fetchPaginatedJson({
            url: `https://api.github.com/repos/${repo}/issues/${num}/events?per_page=100`,
            token,
            fetchImpl,
            label: `events for #${num}`,
          })
        : [];

      const decision = decideIssueAction({
        issue,
        comments,
        events,
        tag,
        isPrerelease,
        autoClose,
        releasePublishedAt,
        allowedBotLogins,
      });
      if (decision.action === "skip") {
        logger.log(`Issue #${num}: skipped (${decision.reason}).`);
        results.push({ issue: num, ...decision });
        continue;
      }

      if (dryRun) {
        logger.log(`Issue #${num}: [dry-run] would ${decision.action}.`);
        results.push({ issue: num, ...decision, dryRun: true });
        continue;
      }

      // Close BEFORE posting the comment so a transient close failure never leaves behind
      // a "closed automatically" comment that blocks retry; if close succeeds and comment
      // fails, the next run sees the issue closed without a marker and posts the comment.
      if (decision.action === "comment_and_close" || decision.action === "close_only") {
        const closeRes = await fetchImpl(issueUrl, {
          method: "PATCH",
          headers: {
            ...githubHeaders(token),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ state: "closed", state_reason: "completed" }),
        });
        if (!closeRes.ok) {
          const detail = await closeRes.text().catch(() => "");
          throw new Error(`PATCH close failed (${closeRes.status}): ${detail}`);
        }
      }

      if (decision.action === "comment_and_close" || decision.action === "comment_only") {
        const body = buildReleaseComment({
          tag,
          releaseUrl,
          isPrerelease,
          willClose: decision.willClose,
          autoClose,
        });
        const commentRes = await fetchImpl(
          `https://api.github.com/repos/${repo}/issues/${num}/comments`,
          {
            method: "POST",
            headers: {
              ...githubHeaders(token),
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ body }),
          },
        );
        if (!commentRes.ok) {
          const detail = await commentRes.text().catch(() => "");
          throw new Error(`POST comment failed (${commentRes.status}): ${detail}`);
        }
      }

      logger.log(`Issue #${num}: ${decision.action} succeeded.`);
      results.push({ issue: num, ...decision });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Issue #${num}: error - ${msg}`);
      errors.push({ issue: num, error: msg });
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Failed processing ${errors.length} issue(s): ${errors
        .map((e) => `#${e.issue} (${e.error})`)
        .join("; ")}`,
    );
  }

  return results;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const repo = (process.env.GITHUB_REPOSITORY ?? "").trim();
  const token = (process.env.GH_TOKEN ?? "").trim();
  const tag = (process.env.RELEASE_TAG ?? "").trim();
  const releaseUrl = (process.env.RELEASE_URL ?? "").trim();
  const releaseBody = process.env.RELEASE_BODY ?? "";
  const releasePublishedAt = (process.env.RELEASE_PUBLISHED_AT ?? "").trim();
  const isPrerelease = (process.env.IS_PRERELEASE ?? "").trim().toLowerCase() === "true";
  const autoClose = (process.env.AUTO_CLOSE_ISSUES ?? "true").trim().toLowerCase() !== "false";

  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`Invalid GITHUB_REPOSITORY: '${repo}'`);
  }
  if (!tag || !TAG_REGEX.test(tag)) {
    throw new Error(`Invalid RELEASE_TAG: '${tag}'`);
  }
  if (!releaseUrl) {
    throw new Error("Missing RELEASE_URL");
  }
  if (!dryRun && !token) {
    throw new Error("Missing GH_TOKEN");
  }

  // Published Release Notes are the authoritative source for notifying/closing issues so
  // reverted commits or unfinished WIP Refs never trigger false closures.
  const releaseIssueNumbers = extractIssuesFromReleaseBody(releaseBody, repo);

  if (token) {
    try {
      const releases = await fetchPublishedReleases({ repo, token });
      const prevTag = selectPreviousPublishedReleaseTag({
        releases,
        currentTag: tag,
        isPrerelease,
      });
      if (!prevTag) {
        console.log(
          `No previous published reachable release found for ${tag}; skipping commit consistency check.`,
        );
      } else {
        const commits = readCommitsInRange({ prevTag, tag });
        const unlisted = findUnlistedCommitIssues({ commits, releaseIssueNumbers });
        if (unlisted.length > 0) {
          console.log(
            `::warning::Active commits in ${prevTag}..${tag} reference issue(s) missing from ${tag} Release Notes: ${unlisted
              .map((n) => `#${n}`)
              .join(", ")}. They were NOT auto-closed.`,
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`::warning::Skipped commit consistency check for ${tag}: ${msg}`);
    }
  } else if (dryRun) {
    console.log("[dry-run] GH_TOKEN not set; skipping published-release consistency check.");
  }

  if (releaseIssueNumbers.length === 0) {
    console.log(`No repository issue URLs found in ${tag} Release Notes.`);
    return;
  }

  console.log(
    `Found ${releaseIssueNumbers.length} issue(s) in ${tag} Release Notes: ${releaseIssueNumbers
      .map((n) => `#${n}`)
      .join(", ")}`,
  );

  if (dryRun && !token) {
    console.log("[dry-run] GH_TOKEN not set; skipping GitHub API calls.");
    return;
  }

  if (!autoClose) {
    console.log("AUTO_CLOSE_ISSUES=false; commenting only without closing issues.");
  }

  await processIssues({
    repo,
    token,
    tag,
    releaseUrl,
    isPrerelease,
    autoClose,
    releasePublishedAt,
    issueNumbers: releaseIssueNumbers,
    dryRun,
  });
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
