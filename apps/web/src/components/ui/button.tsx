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
    "bg-primary text-primary-foreground hover:bg-primary-hover shadow-[var(--shadow-sm)] border border-transparent",
  primary:
    "bg-primary text-primary-foreground hover:bg-primary-hover shadow-[var(--shadow-sm)] border border-transparent",
  secondary:
    "bg-surface text-text border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-subtle)]",
  outline:
    "border border-[var(--border-hairline)] bg-surface text-text hover:bg-[var(--bg-hover)] hover:border-[var(--border-subtle)]",
  ghost: "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]",
  destructive:
    "bg-danger text-danger-foreground hover:bg-danger/90 shadow-[var(--shadow-sm)] border border-transparent",
  danger:
    "bg-danger text-danger-foreground hover:bg-danger/90 shadow-[var(--shadow-sm)] border border-transparent",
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
          "inline-flex items-center justify-center font-medium rounded-[var(--radius-control)] transition-colors duration-150",
          "focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none",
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
