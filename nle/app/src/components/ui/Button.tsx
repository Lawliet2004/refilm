import React from "react";
import { Tooltip } from "./Tooltip";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "agent";
export type ButtonSize = "xs" | "sm" | "md";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  active?: boolean;
  tooltip?: string;
  shortcut?: string;
  disabledReason?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = "secondary",
      size = "sm",
      active = false,
      tooltip,
      shortcut,
      disabledReason,
      disabled,
      className = "",
      children,
      ...rest
    },
    ref,
  ) => {
    const btn = (
      <button
        ref={ref}
        type={rest.type ?? "button"}
        disabled={disabled}
        className={`rf-btn rf-btn--${variant} rf-btn--${size} ${active ? "is-active" : ""} ${className}`}
        {...rest}
      >
        {children}
      </button>
    );

    const tip = disabled && disabledReason ? disabledReason : tooltip;
    if (tip) {
      return (
        <Tooltip label={tip} shortcut={disabled ? undefined : shortcut}>
          {disabled ? <span className="rf-disabled-wrap">{btn}</span> : btn}
        </Tooltip>
      );
    }
    return btn;
  },
);
Button.displayName = "Button";

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  shortcut?: string;
  /** One plain sentence shown under the name. */
  about?: string;
  active?: boolean;
  variant?: "ghost" | "surface" | "accent" | "agent" | "danger";
  size?: "xs" | "sm" | "md";
  side?: "top" | "bottom" | "left" | "right";
  disabledReason?: string;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    {
      label,
      shortcut,
      about,
      active = false,
      variant = "ghost",
      size = "sm",
      side = "bottom",
      disabledReason,
      disabled,
      className = "",
      children,
      ...rest
    },
    ref,
  ) => {
    const btn = (
      <button
        ref={ref}
        type={rest.type ?? "button"}
        aria-label={label}
        aria-pressed={active ? true : undefined}
        disabled={disabled}
        className={`rf-icon-btn rf-icon-btn--${variant} rf-icon-btn--${size} ${active ? "is-active" : ""} ${className}`}
        {...rest}
      >
        {children}
      </button>
    );

    const tip = disabled && disabledReason ? disabledReason : label;
    return (
      <Tooltip
        label={tip}
        about={disabled ? undefined : about}
        shortcut={disabled ? undefined : shortcut}
        side={side}
      >
        {disabled ? <span className="rf-disabled-wrap">{btn}</span> : btn}
      </Tooltip>
    );
  },
);
IconButton.displayName = "IconButton";
