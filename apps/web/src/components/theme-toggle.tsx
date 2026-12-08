import { Moon, Sun } from "lucide-react";
import { useThemeStore } from "../stores/theme";
import { Button } from "./ui/button";

export function ThemeToggle() {
  const effectiveTheme = useThemeStore((s) => s.effectiveTheme);
  const setTheme = useThemeStore((s) => s.setTheme);

  const isDark = effectiveTheme === "dark";
  const handleToggle = () => {
    setTheme(isDark ? "light" : "dark");
  };

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleToggle}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      className="gap-2"
    >
      {isDark ? (
        <Sun className="h-4 w-4 text-primary" aria-hidden="true" />
      ) : (
        <Moon className="h-4 w-4 text-primary" aria-hidden="true" />
      )}
      <span>{isDark ? "Dark" : "Light"}</span>
    </Button>
  );
}
