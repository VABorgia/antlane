import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TranslationKey } from "../i18n";
import {
  buildRuleExitProbeCardModel,
  computeProbeCardPosition,
  countryCodeToFlagEmoji,
  EXIT_GUARD_AI_SERVICES,
  type ProbeCardPosition,
} from "../exitGuardHelpers";
import type { ExitIpInfo, Locale } from "../types";

export interface RuleExitProbeBadgeProps {
  probe: ExitIpInfo;
  locale: Locale;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export function RuleExitProbeBadge({ probe, locale, t }: RuleExitProbeBadgeProps) {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const tooltipId = useId();
  const [open, setOpen] = useState(false);
  const [cardPos, setCardPos] = useState<ProbeCardPosition | null>(null);

  const model = useMemo(
    () => buildRuleExitProbeCardModel(probe, locale, t),
    [probe, locale, t],
  );
  const flag = countryCodeToFlagEmoji(probe.country_code);
  const tooltipVisible = open && model.rows.length > 0;

  useEffect(() => {
    if (!tooltipVisible || typeof window === "undefined") {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [tooltipVisible]);

  useLayoutEffect(() => {
    if (!open || model.rows.length === 0) {
      setCardPos(null);
      return;
    }
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    const updatePosition = () => {
      const anchor = anchorRef.current;
      const card = cardRef.current;
      if (!anchor || !card) return;
      const titlebarBottom =
        document.querySelector(".titlebar")?.getBoundingClientRect().bottom ?? 38;
      const safeTop = Math.max(0, titlebarBottom) + 8;
      const anchorRect = anchor.getBoundingClientRect();
      if (anchorRect.bottom <= safeTop || anchorRect.top >= window.innerHeight) {
        setOpen(false);
        setCardPos(null);
        return;
      }
      const rect = card.getBoundingClientRect();
      const next = computeProbeCardPosition({
        anchorRect,
        cardWidth: rect.width,
        cardHeight: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        safeTop,
      });
      setCardPos((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.placement === next.placement
          ? prev
          : next,
      );
    };

    updatePosition();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(updatePosition);
      if (cardRef.current) ro.observe(cardRef.current);
      if (anchorRef.current) ro.observe(anchorRef.current);
    }
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      ro?.disconnect();
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [open, model]);

  return (
    <>
      <span
        ref={anchorRef}
        className="rule-exit-capsule"
        tabIndex={0}
        aria-describedby={tooltipVisible ? tooltipId : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setOpen(false);
          }
        }}
      >
        {flag && <span className="rule-exit-flag">{flag}</span>}
        <span className="mono">{probe.country_code || probe.ip}</span>
        {typeof probe.risk_score === "number" && (
          <span
            className={`rule-exit-risk ${
              probe.risk_score <= 25
                ? "is-low"
                : probe.risk_score <= 60
                  ? "is-med"
                  : "is-high"
            }`}
          >
            {probe.risk_score}
          </span>
        )}
        {probe.network_type === "datacenter" && (
          <span className="rule-exit-net is-dc">DC</span>
        )}
        {(probe.ai_probes?.length ?? 0) > 0 && (
          <span className="rule-exit-ai-dots">
            {EXIT_GUARD_AI_SERVICES.map((svc) => {
              const item = probe.ai_probes?.find(
                (p) => p.service.toLowerCase() === svc,
              );
              if (!item) return null;
              const dotCls =
                item.status === "available"
                  ? "is-ok"
                  : item.status === "restricted"
                    ? "is-bad"
                    : "is-unk";
              return <span key={svc} className={`rule-exit-ai-dot ${dotCls}`} />;
            })}
          </span>
        )}
      </span>

      {tooltipVisible &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={cardRef}
            id={tooltipId}
            className={`lane-card rule-probe-card is-${model.dotTone}`}
            role="tooltip"
            data-placement={cardPos?.placement}
            style={
              cardPos
                ? {
                    left: cardPos.left,
                    top: cardPos.top,
                    width: cardPos.width,
                    visibility: "visible",
                  }
                : { left: 0, top: 0, width: 260, visibility: "hidden" }
            }
          >
            <div className="lane-card-head">
              <span className="lane-card-dot" />
              <span className="lane-card-name">{model.title}</span>
            </div>
            <dl className="lane-card-rows">
              {model.rows.map((row) => (
                <div key={row.key} className="lane-card-row">
                  <dt>{row.label}</dt>
                  <dd
                    className={[
                      row.tone ? `is-${row.tone}` : "",
                      row.mono ? "mono" : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined}
                  >
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>,
          document.body,
        )}
    </>
  );
}
