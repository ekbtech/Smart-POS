import type { KeyboardEvent, ReactNode } from "react";

type SpreadsheetGridProps = {
  children: ReactNode;
  className?: string;
  tableClassName?: string;
  onAddRow?: () => void;
};

export function SpreadsheetGrid({
  children,
  className = "",
  tableClassName = "product-table",
  onAddRow,
}: SpreadsheetGridProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    if (event.key !== "Enter" || event.defaultPrevented
      || !(event.target instanceof HTMLInputElement
        || event.target instanceof HTMLSelectElement
        || event.target instanceof HTMLTextAreaElement)
      || (event.target instanceof HTMLTextAreaElement && event.shiftKey)) return;
    const table = event.currentTarget;
    const cells = Array.from(table.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      'input:not([type="checkbox"]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled]):not([readonly])',
    ));
    const currentIndex = cells.indexOf(event.target);
    if (currentIndex < 0) return;
    event.preventDefault();
    const nextCell = cells[currentIndex + (event.shiftKey ? -1 : 1)];
    if (nextCell) {
      nextCell.focus();
      return;
    }
    if (event.shiftKey || !onAddRow) return;
    onAddRow();
    window.requestAnimationFrame(() => {
      table.querySelector<HTMLElement>(
        'tbody tr:last-child input:not([type="checkbox"]):not([disabled]), tbody tr:last-child select:not([disabled])',
      )?.focus();
    });
  };

  return <table className={`spreadsheet-grid ${tableClassName} ${className}`.trim()} onKeyDown={handleKeyDown}>{children}</table>;
}
