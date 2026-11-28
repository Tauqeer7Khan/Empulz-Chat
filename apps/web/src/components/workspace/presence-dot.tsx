interface PresenceDotProps {
  online: boolean;
  className?: string;
}

export function PresenceDot({ online, className = "" }: PresenceDotProps) {
  return (
    <span
      role="img"
      aria-label={online ? "Online" : "Offline"}
      title={online ? "Online" : "Offline"}
      className={`inline-block h-2 w-2 rounded-full shrink-0 ${
        online ? "bg-emerald-500" : "bg-muted/40 border border-border"
      } ${className}`}
    />
  );
}
