import type { ButtonHTMLAttributes, ReactNode } from "react";
import { UacShieldIcon } from "../Icons";

export type ButtonVariant = "default" | "primary" | "danger" | "warn" | "ghost";
export type ButtonSize = "default" | "sm";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  iconOnly?: boolean;
  active?: boolean;
  uacLocked?: boolean;
  onUacElevate?: () => void;
  showUacShield?: boolean;
  children: ReactNode;
}

/** Unified push button wrapping `.btn` and its standard modifiers. */
export function Button({
  variant = "default",
  size = "default",
  iconOnly = false,
  active = false,
  uacLocked = false,
  onUacElevate,
  showUacShield = false,
  type = "button",
  className = "",
  disabled,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const uacInteractive = Boolean(uacLocked && !disabled);
  const classes = [
    "btn",
    variant !== "default" ? `is-${variant}` : "",
    size === "sm" ? "is-sm" : "",
    iconOnly ? "is-icon" : "",
    active ? "is-active" : "",
    uacInteractive ? "is-uac-locked" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type={type}
      className={classes}
      disabled={disabled}
      data-uac-locked={uacInteractive ? "true" : undefined}
      onClick={
        uacInteractive
          ? (e) => {
              e.stopPropagation();
              onUacElevate?.();
            }
          : onClick
      }
      {...rest}
    >
      {uacInteractive ? (
        iconOnly ? (
          <>
            {children}
            <span className="uac-shield-corner" aria-hidden="true">
              <UacShieldIcon width={10} height={10} />
            </span>
          </>
        ) : (
          <>
            <UacShieldIcon width={13} height={13} className="uac-shield-inline" />
            {children}
          </>
        )
      ) : showUacShield ? (
        <>
          <UacShieldIcon width={13} height={13} className="uac-shield-inline" />
          {children}
        </>
      ) : (
        children
      )}
    </button>
  );
}
