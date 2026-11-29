import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "../../lib/cn";

export type ButtonVariant =
  "default" | "primary" | "secondary" | "destructive" | "danger" | "ghost" | "outline";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg" | "icon";
  isLoading?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  default:
    "bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-hover)] shadow-xs border border-transparent",
  primary:
    "bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-hover)] shadow-xs border border-transparent",
  secondary:
    "bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-subtle)]",
  outline:
    "border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-subtle)]",
  ghost: "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]",
  destructive:
    "bg-danger text-danger-foreground hover:bg-danger/90 shadow-xs border border-transparent",
  danger: "bg-danger text-danger-foreground hover:bg-danger/90 shadow-xs border border-transparent",
};

const SIZE_CLASSES: Record<NonNullable<ButtonProps["size"]>, string> = {
  sm: "h-8 px-3 text-xs",
  md: "h-9 px-4 text-sm",
  lg: "h-11 px-6 text-base",
  icon: "h-9 w-9 p-0",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "default",
      size = "md",
      type = "button",
      isLoading = false,
      disabled,
      children,
      ...props
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || isLoading}
        className={cn(
          "inline-flex items-center justify-center font-medium rounded-lg transition-colors duration-150",
          "focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:outline-none",
          "motion-reduce:transition-none disabled:opacity-50 disabled:pointer-events-none cursor-pointer",
          VARIANT_CLASSES[variant],
          SIZE_CLASSES[size],
          className,
        )}
        {...props}
      >
        {isLoading && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
        {children}
      </button>
    );
  },
);
Button.displayName = "Button";
