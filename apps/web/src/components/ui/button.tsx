import * as React from "react";
import { cn } from "../../lib/cn";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "outline" | "ghost" | "danger";
  size?: "sm" | "md" | "lg" | "icon";
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "md", type = "button", ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          "inline-flex items-center justify-center font-medium rounded-md transition-colors",
          "focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none",
          "motion-reduce:transition-none disabled:opacity-50 disabled:pointer-events-none cursor-pointer",
          {
            "bg-primary text-primary-foreground hover:bg-primary-hover shadow-sm":
              variant === "default",
            "border border-border bg-surface hover:bg-border/30 text-text": variant === "outline",
            "hover:bg-surface text-text": variant === "ghost",
            "bg-danger text-danger-foreground hover:bg-danger/90 shadow-sm": variant === "danger",
            "h-8 px-3 text-xs": size === "sm",
            "h-9 px-4 text-sm": size === "md",
            "h-11 px-6 text-base": size === "lg",
            "h-9 w-9 p-0": size === "icon",
          },
          className,
        )}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";
