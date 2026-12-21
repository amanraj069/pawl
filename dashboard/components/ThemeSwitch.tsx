"use client";
import { useEffect, useState } from "react";
import { THEME_KEY } from "@/lib/theme";

type Choice = "system" | "light" | "dark";
const CHOICES: readonly { value: Choice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function apply(choice: Choice): void {
  const dark = choice === "dark" || (choice === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function ThemeSwitch() {
  const [choice, setChoice] = useState<Choice>("system");

  useEffect(() => {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") setChoice(saved);
  }, []);

  useEffect(() => {
    if (choice !== "system") return undefined;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => { apply("system"); };
    media.addEventListener("change", follow);
    return () => { media.removeEventListener("change", follow); };
  }, [choice]);

  function pick(next: Choice): void {
    setChoice(next);
    localStorage.setItem(THEME_KEY, next);
    apply(next);
  }

  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="label" id="theme-label">Theme</span>
      <div className="segmented" role="group" aria-labelledby="theme-label">
        {CHOICES.map((c) => (
          <button key={c.value} type="button" aria-pressed={choice === c.value} onClick={() => { pick(c.value); }}>
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}
