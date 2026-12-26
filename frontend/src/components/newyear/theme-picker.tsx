import { useEffect, useRef, useState } from "react";
import { NEW_YEAR_ASSETS } from "../../assets/newyear";
import { getStoredSkin, useSkinStore, type Skin } from "../../stores/skin";

export const THEME_OPTIONS: ReadonlyArray<{
  value: Skin;
  name: string;
  detail: string;
  preview: string;
}> = [
  {
    value: "default",
    name: "Default Theme",
    detail: "Clean. Simple. Professional.",
    preview: NEW_YEAR_ASSETS.previewDefault,
  },
  {
    value: "newyear",
    name: "New Year Theme",
    detail: "Celebrate the New Year!",
    preview: NEW_YEAR_ASSETS.previewNewYear,
  },
];

/** Theme popup: opens from the "Change theme" buttons. */
export function ThemePicker() {
  const isOpen = useSkinStore((s) => s.pickerOpen);
  return isOpen ? <ThemePickerDialog /> : null;
}

function ThemePickerDialog() {
  const setSkin = useSkinStore((s) => s.setSkin);
  const close = useSkinStore((s) => s.closePicker);
  // Someone who has never picked a theme sees the new one preselected.
  const [choice, setChoice] = useState<Skin>(() => getStoredSkin() ?? "newyear");
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    dialog?.querySelector<HTMLInputElement>("input:checked")?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      previous?.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="theme-picker-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-[720px] overflow-auto rounded-[28px] border-2 border-white bg-[#fff4f1] p-0 font-regular text-[#1d1412] shadow-[0_18px_46px_#0004] backdrop:bg-[#2b1a2a2e] backdrop:backdrop-blur-[4px]"
    >
      <div className="relative isolate px-4 pt-5 pb-3 text-center sm:px-11">
        <img
          src={NEW_YEAR_ASSETS.chatLight}
          alt=""
          className="absolute inset-0 -z-20 size-full object-cover"
        />
        <div className="absolute inset-0 -z-10 bg-[#fff4f1d1]" />
        <button
          type="button"
          aria-label="Close theme picker"
          onClick={close}
          className="absolute top-3 right-3 grid size-11 cursor-pointer place-items-center rounded-full bg-white/90 text-base hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1d1412]"
        >
          ✕
        </button>
        <img src={NEW_YEAR_ASSETS.iconWand} alt="" className="mx-auto mb-3 w-11" />
        <h2
          id="theme-picker-title"
          className="px-8 font-bold-face text-xl leading-tight sm:text-[27px]"
        >
          A Fresh Look for the <span className="text-[#ff5a10]">New Year!</span>
        </h2>
        <p className="mt-1.5 text-sm sm:text-[17px]">Choose your preferred theme to continue</p>

        <fieldset className="mt-6 grid min-w-0 grid-cols-2 gap-2.5 sm:gap-6">
          <legend className="sr-only">Preferred theme</legend>
          {THEME_OPTIONS.map((option) => {
            const isSelected = choice === option.value;
            return (
              <label
                key={option.value}
                className={`relative block min-w-0 cursor-pointer rounded-2xl bg-[#fff7f5] text-left has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-4 has-[:focus-visible]:outline-[#1d1412] ${
                  isSelected ? "ring-2 ring-[#ff8a10]" : "ring-1 ring-[#ebdddd]"
                }`}
              >
                <input
                  className="sr-only"
                  type="radio"
                  name="site-theme"
                  value={option.value}
                  checked={isSelected}
                  onChange={() => setChoice(option.value)}
                />
                {option.value === "newyear" && (
                  <span className="absolute -top-3 -right-1.5 z-10 rounded-full bg-[#ff7a10] px-3 py-1 text-xs font-semi text-white sm:text-sm">
                    ✦ New
                  </span>
                )}
                <img
                  src={option.preview}
                  alt=""
                  className={`block aspect-[358/218] w-full rounded-t-2xl object-contain ${
                    option.value === "newyear" ? "bg-[#171433]" : "bg-[#fff0df]"
                  }`}
                />
                <span className="flex min-h-16 items-center gap-2 px-2.5 py-2 sm:gap-4 sm:px-5">
                  <span
                    aria-hidden="true"
                    className={`grid size-6 shrink-0 place-items-center rounded-full border-2 ${
                      isSelected ? "border-[#ff6a10]" : "border-[#8d7d79]"
                    }`}
                  >
                    {isSelected && <span className="size-3 rounded-full bg-[#ff6a10]" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm leading-tight font-semi sm:text-base">
                      {option.name}
                    </span>
                    <span className="mt-0.5 block text-xs leading-tight text-[#3a2c2a] sm:text-[13px]">
                      {option.detail}
                    </span>
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>

        <button
          type="button"
          onClick={() => {
            setSkin(choice);
            close();
          }}
          className="mt-6 inline-flex min-h-12 cursor-pointer items-center justify-center rounded-full bg-[#ff6a10] px-5 text-[15px] whitespace-nowrap sm:px-8 sm:text-base font-semi text-white hover:bg-[#dd4e00] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1d1412]"
        >
          {choice === "newyear" ? "✨ Switch to New Year Theme →" : "Use Default Theme →"}
        </button>
        <button
          type="button"
          onClick={close}
          className="mx-auto mt-1 block min-h-11 cursor-pointer rounded px-4 text-[15px] text-[#70605c] hover:underline focus-visible:outline-2 focus-visible:outline-[#1d1412]"
        >
          Maybe Later
        </button>
      </div>
    </dialog>
  );
}
