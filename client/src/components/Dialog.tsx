import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

// One modal, so every panel behaves the same way: a native dialog keeps focus
// inside itself, closes on Escape or backdrop click, and stays padded away from
// narrow mobile viewport edges.

interface DialogProps {
  label: string;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  maxWidthClass?: string;
}

export default function Dialog({
  label,
  title,
  subtitle,
  onClose,
  children,
  footer,
  maxWidthClass = "max-w-lg",
}: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!el.open) el.showModal();
    const onBackdropClick = (event: MouseEvent) => {
      if (event.target === el) el.close();
    };
    el.addEventListener("click", onBackdropClick);
    return () => el.removeEventListener("click", onBackdropClick);
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-label={label}
      onClose={onClose}
      className={`m-auto max-h-[85dvh] w-[calc(100%-2rem)] ${maxWidthClass} rounded-xl border border-slate-200/80 bg-white p-0 text-slate-900 shadow-xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 [&::backdrop]:bg-slate-900/45 [&::backdrop]:backdrop-blur-[1px]`}
    >
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="min-w-0">
          <h2 className="m-0 truncate text-base font-semibold">{title}</h2>
          {subtitle && (
            <p className="m-0 truncate text-[0.8125rem] text-slate-500 dark:text-slate-400">
              {subtitle}
            </p>
          )}
        </div>
        <button
          type="button"
          className="-mr-2 flex h-11 w-11 flex-none items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 active:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          onClick={() => dialog.current?.close()}
          aria-label="Close"
        >
          <X size={18} />
        </button>
      </header>

      <div className="max-h-[60dvh] overflow-y-auto px-4 py-3">{children}</div>

      {footer && (
        <footer className="flex items-center gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          {footer}
        </footer>
      )}
    </dialog>
  );
}
