import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, Clock } from "lucide-react";

type SnoozeOption = {
  label: string;
  value: number | "until-start";
};

const options: SnoozeOption[] = [
  { label: "5 minutes", value: 5 },
  { label: "10 minutes", value: 10 },
  { label: "15 minutes", value: 15 },
  { label: "Until meeting starts", value: "until-start" },
];

type SnoozeMenuProps = {
  onSnooze: (minutes: number | "until-start") => void;
};

export function SnoozeMenu({ onSnooze }: SnoozeMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function closeOnOutsidePointer(event: PointerEvent) {
      if (
        !menuRef.current?.contains(event.target as Node) &&
        !triggerRef.current?.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [open]);

  function closeAndReturnFocus() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>, index: number) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndReturnFocus();
      return;
    }

    let nextIndex = index;
    if (event.key === "ArrowDown") nextIndex = (index + 1) % options.length;
    if (event.key === "ArrowUp") nextIndex = (index + options.length - 1) % options.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = options.length - 1;

    if (nextIndex !== index) {
      event.preventDefault();
      itemRefs.current[nextIndex]?.focus();
    }
  }

  return (
    <div className="snooze-menu-wrap">
      <button
        ref={triggerRef}
        className="meeting-btn meeting-btn-secondary"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Clock size={15} aria-hidden="true" />
        Snooze
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="snooze-menu" ref={menuRef} role="menu" aria-label="Snooze meeting">
          {options.map((option, index) => (
            <div
              key={option.label}
              role="none"
              onKeyDown={(event) => handleMenuKeyDown(event, index)}
            >
              <button
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                className="snooze-menu-item"
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  onSnooze(option.value);
                  closeAndReturnFocus();
                }}
              >
                {option.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
