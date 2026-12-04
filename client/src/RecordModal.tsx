import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";

export function RecordModal({
  title, onRequestClose, actions, children, className = "", closeDisabled = false, open = true,
}: {
  title: string;
  onRequestClose: () => void;
  actions: ReactNode;
  children: ReactNode;
  className?: string;
  closeDisabled?: boolean;
  open?: boolean;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const scrollY = window.scrollY;
    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
    dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
      previousFocus?.focus();
      window.scrollTo(0, scrollY);
    };
  }, [open]);
  if (!open) return <>{children}</>;
  return createPortal(
    <div className="record-edit-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !closeDisabled) onRequestClose();
    }}>
      <section ref={dialogRef} className={`record-edit-modal ${className}`} role="dialog" aria-modal="true"
        aria-labelledby={titleId} tabIndex={-1} onKeyDown={(event) => {
          if (event.key === "Escape" && !closeDisabled) { event.preventDefault(); onRequestClose(); }
        }}>
        <header className="record-edit-modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="record-edit-modal-close" aria-label="Close dialog" onClick={onRequestClose} disabled={closeDisabled}>
            <X size={18} />
          </button>
        </header>
        <div className="record-edit-modal-body">{children}</div>
        <footer className="record-edit-modal-actions">{actions}</footer>
      </section>
    </div>,
    document.body,
  );
}
