import {
  parseCustomProxyMihomoName,
  type DiscoveredCliTool,
  type ShimConfig,
  type ShimDiagnosticIssue,
  type ShimDoctorReport,
} from "./types";
import type { TranslationKey } from "./i18n";

export const RESERVED_SHIM_NAMES = new Set<string>([
  "antlane",
  "antlane-service",
  "antlane-cli",
  "mihomo",
  "cmd",
  "powershell",
  "pwsh",
  "explorer",
  "svchost",
  "conhost",
  "csrss",
  "wininit",
  "winlogon",
  "lsass",
  "services",
  "smss",
  "system",
  "dwm",
  "taskmgr",
  "regedit",
  "reg",
  "sc",
  "net",
  "netsh",
  "ipconfig",
  "whoami",
  "where",
  "findstr",
  "tasklist",
  "taskkill",
  "wt",
  "notepad",
  "calc",
  "mmc",
  "msiexec",
  "rundll32",
  "wscript",
  "cscript",
  "schtasks",
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

export type ShimNameValidationError =
  | "empty"
  | "has_path"
  | "has_dot"
  | "too_long"
  | "invalid_chars"
  | "reserved";

export function validateShimName(raw: string): {
  normalized: string;
  error: ShimNameValidationError | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { normalized: "", error: "empty" };
  if (trimmed.includes("\\") || trimmed.includes("/") || trimmed.includes(":")) {
    return { normalized: trimmed.toLowerCase(), error: "has_path" };
  }
  if (trimmed.includes(".")) {
    return { normalized: trimmed.toLowerCase(), error: "has_dot" };
  }
  const normalized = trimmed.toLowerCase();
  if (normalized.length > 64) {
    return { normalized, error: "too_long" };
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(normalized)) {
    return { normalized, error: "invalid_chars" };
  }
  if (RESERVED_SHIM_NAMES.has(normalized)) {
    return { normalized, error: "reserved" };
  }
  return { normalized, error: null };
}

export const SHIM_ROUTE_PROXY_PREFIX = "proxy:";
export const SHIM_ROUTE_MIHOMO_PREFIX = "mihomo:";

export function makeShimProxyRouteOptionValue(selector: string): string {
  return `${SHIM_ROUTE_PROXY_PREFIX}${selector}`;
}

export function makeShimMihomoRouteOptionValue(target: string): string {
  return `${SHIM_ROUTE_MIHOMO_PREFIX}${target}`;
}

/**
 * Encodes a unified route dropdown value into `mihomo_target` vs `proxy_selector`
 * for `ShimConfig`. Explicit `proxy:` / `mihomo:` prefixes guarantee lossless
 * round-trips even when a saved standalone proxy is referenced by name or is
 * temporarily missing from the live proxy list.
 */
export function encodeShimRouteSelection(selection: string): {
  mihomo_target: string | null;
  proxy_selector: string | null;
} {
  const trimmed = selection.trim();
  if (!trimmed) {
    return { mihomo_target: null, proxy_selector: null };
  }
  if (trimmed.startsWith(SHIM_ROUTE_PROXY_PREFIX)) {
    const selector = trimmed.slice(SHIM_ROUTE_PROXY_PREFIX.length).trim();
    return selector
      ? { mihomo_target: null, proxy_selector: selector }
      : { mihomo_target: null, proxy_selector: null };
  }
  if (trimmed.startsWith(SHIM_ROUTE_MIHOMO_PREFIX)) {
    const target = trimmed.slice(SHIM_ROUTE_MIHOMO_PREFIX.length).trim();
    return target
      ? { mihomo_target: target, proxy_selector: null }
      : { mihomo_target: null, proxy_selector: null };
  }
  const customId = parseCustomProxyMihomoName(trimmed);
  if (customId) {
    return { mihomo_target: null, proxy_selector: customId };
  }
  return { mihomo_target: trimmed, proxy_selector: null };
}

/**
 * Decodes a `ShimConfig` back into the typed unified route dropdown value.
 */
export function decodeShimRouteSelection(
  shim: Pick<ShimConfig, "mihomo_target" | "proxy_selector">,
): string {
  const proxySel = shim.proxy_selector?.trim();
  if (proxySel) {
    return makeShimProxyRouteOptionValue(proxySel);
  }
  const target = shim.mihomo_target?.trim();
  if (target) {
    return makeShimMihomoRouteOptionValue(target);
  }
  return "";
}

export function getShimHealthFlags(
  name: string,
  doctor: ShimDoctorReport | null | undefined,
): {
  shadowed: boolean;
  missingTarget: boolean;
  missingBinary: boolean;
  outdated: boolean;
  resolvedTarget: string | null;
} {
  if (!doctor) {
    return {
      shadowed: false,
      missingTarget: false,
      missingBinary: false,
      outdated: false,
      resolvedTarget: null,
    };
  }
  const lower = name.toLowerCase();
  return {
    shadowed: doctor.shadowed_shims.some((s) => s.toLowerCase() === lower),
    missingTarget: doctor.missing_target_shims.some((s) => s.toLowerCase() === lower),
    missingBinary: doctor.missing_binary_shims.some((s) => s.toLowerCase() === lower),
    outdated: doctor.outdated_shims.some((s) => s.toLowerCase() === lower),
    resolvedTarget: doctor.resolved_targets?.[name] ?? doctor.resolved_targets?.[lower] ?? null,
  };
}

export function filterUnshimmedDiscoveredTools(
  tools: DiscoveredCliTool[] | null | undefined,
): DiscoveredCliTool[] {
  if (!tools || tools.length === 0) return [];
  return tools.filter((tool) => !tool.already_shimmed);
}

export function formatShimModeTags(shim: ShimConfig): Array<
  "strict" | "root_only" | "quic" | "bypass_ts" | "bypass_lan"
> {
  const tags: Array<"strict" | "root_only" | "quic" | "bypass_ts" | "bypass_lan"> = [];
  if (shim.fail_closed) tags.push("strict");
  if (!shim.include_children) tags.push("root_only");
  if (shim.allow_quic) tags.push("quic");
  if (shim.bypass_tailscale) tags.push("bypass_ts");
  if (shim.bypass_lan_direct) tags.push("bypass_lan");
  return tags;
}

const joinDetailParts = (parts: Array<string | null | undefined>): string | null => {
  const clean = parts.map((p) => p?.trim() ?? "").filter(Boolean);
  return clean.length > 0 ? clean.join(" · ") : null;
};

export interface FormattedShimDoctorIssue {
  message: string;
  detail: string | null;
}

/**
 * Localizes both `message` and `detail` for a `ShimDiagnosticIssue` while preserving
 * structured diagnostic context (`path`, `target_command`, `error`, `path_position`, `locked`).
 */
export function formatShimDoctorIssue(
  issue: ShimDiagnosticIssue,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): FormattedShimDoctorIssue {
  const name = issue.shim_name ?? "";
  switch (issue.code) {
    case "path_not_enabled":
      return {
        message: t("shims.doctorIssue.pathNotEnabled", { name }),
        detail: issue.path ?? issue.detail ?? null,
      };
    case "path_not_first":
      return {
        message: t("shims.doctorIssue.pathNotFirst", { name }),
        detail:
          issue.path_position != null
            ? t("shims.doctorIssue.detailPathPosition", { position: issue.path_position })
            : issue.detail ?? null,
      };
    case "cli_source_missing":
      return {
        message: t("shims.doctorIssue.cliSourceMissing", { name }),
        detail: issue.detail ?? null,
      };
    case "system_path_shadow":
      return {
        message: t("shims.doctorIssue.systemPathShadow", { name }),
        detail: issue.detail ?? null,
      };
    case "shim_binary_missing":
      return {
        message: t("shims.doctorIssue.binaryMissing", { name }),
        detail: joinDetailParts([issue.path, t("shims.doctorIssue.detailRunSyncRegen")]),
      };
    case "shim_binary_outdated":
      return {
        message: t("shims.doctorIssue.binaryOutdated", { name }),
        detail: joinDetailParts([issue.path, issue.detail]),
      };
    case "shim_binary_unreadable":
      return {
        message: t("shims.doctorIssue.binaryUnreadable", { name }),
        detail: joinDetailParts([issue.path, issue.error ?? issue.detail]),
      };
    case "target_missing":
      return {
        message: issue.target_command
          ? t("shims.doctorIssue.targetMissingWithCmd", {
              name,
              target: issue.target_command,
            })
          : t("shims.doctorIssue.targetMissing", { name }),
        detail: issue.error ?? issue.detail ?? null,
      };
    case "orphan_binary":
      if (issue.locked) {
        return {
          message: t("shims.doctorIssue.orphanBinaryLocked", { name }),
          detail: joinDetailParts([
            issue.path,
            t("shims.doctorIssue.detailUnlockAndSync"),
            issue.error,
          ]),
        };
      }
      return {
        message: t("shims.doctorIssue.orphanBinary", { name }),
        detail: joinDetailParts([issue.path, t("shims.doctorIssue.detailRunSyncClean")]),
      };
    case "unverified_binary":
      if (issue.locked || Boolean(issue.error)) {
        return {
          message: t("shims.doctorIssue.unverifiedBinaryUnreadable", { name }),
          detail: joinDetailParts([issue.path, issue.error ?? issue.detail]),
        };
      }
      return {
        message: t("shims.doctorIssue.unverifiedBinary", { name }),
        detail: joinDetailParts([issue.path, t("shims.doctorIssue.detailSyncWillNotDelete")]),
      };
    default:
      return {
        message: issue.message,
        detail: issue.detail ?? null,
      };
  }
}

/**
 * Localizes a `ShimDiagnosticIssue` by its structured `code`, falling back to `issue.message`.
 */
export function formatShimDoctorIssueMessage(
  issue: ShimDiagnosticIssue,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  return formatShimDoctorIssue(issue, t).message;
}
