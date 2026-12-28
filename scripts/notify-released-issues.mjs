import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TAG_REGEX = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const SUBJECT_ISSUE_GROUP_REGEX = /\(issue\s+(#\d+(?:\s*,\s*#\d+)*)\)/gi;
const TRAILER_ISSUE_LINE_REGEX =
  /^\s*(?:Refs|Ref|Fixes|Fix|Closes|Close|Resolves|Resolve):?\s+(#\d+(?:\s*,\s*#\d+)*)\s*$/i;
const HASH_NUMBER_REGEX = /#(\d+)/g;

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

export function collectIssueNumbers({ commitMessages = [], releaseBody = "", repo = "" }) {
  const found = new Set();
  for (const msg of commitMessages) {
    for (const num of extractIssuesFromCommitMessage(msg)) {
      found.add(num);
    }
  }
  for (const num of extractIssuesFromReleaseBody(releaseBody, repo)) {
    found.add(num);
  }
  return [...found].sort((a, b) => a - b);
}

export function releaseNotifyMarker(tag) {
  return `<!-- antlane-release-notify:${tag} -->`;
}

export function hasReleaseNotifyMarker(comments, tag) {
  if (!Array.isArray(comments)) {
    return false;
  }
  const marker = releaseNotifyMarker(tag);
  return comments.some(
    (comment) => typeof comment?.body === "string" && comment.body.includes(marker),
  );
}

export function buildReleaseComment({ tag, releaseUrl, isPrerelease, willClose }) {
  const marker = releaseNotifyMarker(tag);
  const link = `**[Antlane ${tag}](${releaseUrl})**`;

  if (isPrerelease) {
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

  return [
    marker,
    `该问题相关的改动已在 ${link} 中发布。请升级至最新版本验证；若仍有复现，欢迎随时留言或重新打开。`,
    "",
    "---",
    "",
    `Changes related to this issue have been published in ${link}. Please upgrade to the latest release to verify, and feel free to comment or reopen if the problem persists.`,
  ].join("\n");
}

export function decideIssueAction({ issue, comments, tag, isPrerelease }) {
  if (issue?.pull_request) {
    return { action: "skip", reason: "pull_request" };
  }
  if (hasReleaseNotifyMarker(comments, tag)) {
    return { action: "skip", reason: "already_notified" };
  }
  if (issue?.state === "closed" && issue?.state_reason === "not_planned") {
    return { action: "skip", reason: "closed_not_planned" };
  }
  if (issue?.state === "open") {
    return isPrerelease
      ? { action: "comment_only", willClose: false }
      : { action: "comment_and_close", willClose: true };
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

async function fetchAllComments({ repo, issueNumber, token, fetchImpl }) {
  const comments = [];
  let url = `https://api.github.com/repos/${repo}/issues/${issueNumber}/comments?per_page=100`;
  while (url) {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: githubHeaders(token),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`GET comments failed (${res.status}): ${detail}`);
    }
    const page = await res.json();
    if (Array.isArray(page)) {
      comments.push(...page);
    }
    url = parseNextLink(res.headers?.get?.("link"));
  }
  return comments;
}

export function readCommitMessagesSincePreviousTag({ tag, isPrerelease, cwd = process.cwd() }) {
  const describeArgs = isPrerelease
    ? ["describe", "--tags", "--abbrev=0", "--match", "v*", `${tag}^`]
    : ["describe", "--tags", "--abbrev=0", "--match", "v*", "--exclude", "*-*", `${tag}^`];

  let prevTag = "";
  try {
    prevTag = execFileSync("git", describeArgs, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    prevTag = "";
  }

  const range = prevTag ? `${prevTag}..${tag}` : tag;
  const output = execFileSync("git", ["log", "--format=%B%x1e", range], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  return output
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export async function processIssues({
  repo,
  token,
  tag,
  releaseUrl,
  isPrerelease,
  issueNumbers,
  dryRun = false,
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
        : await fetchAllComments({ repo, issueNumber: num, token, fetchImpl });

      const decision = decideIssueAction({ issue, comments, tag, isPrerelease });
      if (decision.action === "skip") {
        logger.log(`Issue #${num}: skipped (${decision.reason}).`);
        results.push({ issue: num, ...decision });
        continue;
      }

      const body = buildReleaseComment({
        tag,
        releaseUrl,
        isPrerelease,
        willClose: decision.willClose,
      });

      if (dryRun) {
        logger.log(`Issue #${num}: [dry-run] would ${decision.action}.`);
        results.push({ issue: num, ...decision, dryRun: true });
        continue;
      }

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

      if (decision.action === "comment_and_close") {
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
  const isPrerelease = (process.env.IS_PRERELEASE ?? "").trim().toLowerCase() === "true";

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

  const commitMessages = readCommitMessagesSincePreviousTag({ tag, isPrerelease });
  const issueNumbers = collectIssueNumbers({ commitMessages, releaseBody, repo });
  if (issueNumbers.length === 0) {
    console.log(`No referenced issues found for ${tag}.`);
    return;
  }

  console.log(
    `Found ${issueNumbers.length} referenced issue(s) for ${tag}: ${issueNumbers
      .map((n) => `#${n}`)
      .join(", ")}`,
  );

  if (dryRun && !token) {
    console.log("[dry-run] GH_TOKEN not set; skipping GitHub API calls.");
    return;
  }

  await processIssues({
    repo,
    token,
    tag,
    releaseUrl,
    isPrerelease,
    issueNumbers,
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
