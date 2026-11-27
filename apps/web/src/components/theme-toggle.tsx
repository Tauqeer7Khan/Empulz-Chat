import { Moon, Sun, Monitor } from "lucide-react";
import { useThemeStore, type Theme } from "../stores/theme";
import { Button } from "./ui/button";

export function ThemeToggle() {
  const { theme, setTheme } = useThemeStore();

  const handleCycle = () => {
    const next: Theme = theme === "system" ? "light" : theme === "light" ? "dark" : "system";
    setTheme(next);
  };

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleCycle}
      aria-label={`Current theme: ${theme}. Click to switch theme.`}
      className="gap-2"
    >
      {theme === "light" && <Sun className="h-4 w-4 text-primary" aria-hidden="true" />}
      {theme === "dark" && <Moon className="h-4 w-4 text-primary" aria-hidden="true" />}
      {theme === "system" && <Monitor className="h-4 w-4 text-primary" aria-hidden="true" />}
      <span className="capitalize">{theme}</span>
    </Button>
  );
}
