import * as Context from "@radix-ui/react-context-menu";
import * as Dialog from "@radix-ui/react-dialog";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, X, type LucideIcon } from "lucide-react";
import React, { useRef, useState } from "react";
import { clamp } from "../../engine/demoProject";
import { Tooltip } from "./Tooltip";

export type MenuItem = {
  label: string;
  icon?: LucideIcon;
  run: () => void;
  hint?: string;
  /** A plain explanation under the label. */
  note?: string;
  active?: boolean;
  disabled?: boolean;
  danger?: boolean;
} | null;
export function MenuRow({ item }: { item: NonNullable<MenuItem> }) {
  return (
    <>
      {item.icon ? <item.icon size={15} /> : <i className="menu-gap" />}
      <span>
        {item.label}
        {item.note && <small>{item.note}</small>}
      </span>
      {item.hint && <kbd>{item.hint}</kbd>}
      {item.active && <Check className="accent" size={14} />}
    </>
  );
}
export function DropdownItems({ items }: { items: MenuItem[] }) {
  return items.map((item, i) =>
    item ? (
      <Dropdown.Item
        key={item.label}
        disabled={item.disabled}
        className={"rf-menu-item" + (item.danger ? " is-danger" : "")}
        onSelect={item.run}
      >
        <MenuRow item={item} />
      </Dropdown.Item>
    ) : (
      <Dropdown.Separator key={i} className="rf-menu-sep" />
    ),
  );
}
export function ContextItems({ items }: { items: MenuItem[] }) {
  return items.map((item, i) =>
    item ? (
      <Context.Item
        key={item.label}
        disabled={item.disabled}
        className={"rf-menu-item" + (item.danger ? " is-danger" : "")}
        onSelect={item.run}
      >
        <MenuRow item={item} />
      </Context.Item>
    ) : (
      <Context.Separator key={i} className="rf-menu-sep" />
    ),
  );
}
export function Menu({
  label,
  children,
  items,
  align = "start",
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  items: MenuItem[];
  align?: "start" | "end" | "center";
  className?: string;
}) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger className={"menu-trigger " + className} aria-label={label} title={label}>
        {children}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className="rf-menu"
          sideOffset={6}
          align={align}
          collisionPadding={8}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DropdownItems items={items} />
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
export function Select({
  value,
  label,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: (string | [string, string])[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="select-wrap">
      <select aria-label={label} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) =>
          typeof o === "string" ? (
            <option key={o}>{o}</option>
          ) : (
            <option key={o[0]} value={o[0]}>
              {o[1]}
            </option>
          ),
        )}
      </select>
      <ChevronDown size={14} />
    </div>
  );
}
export function Range({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  onCommit,
  className = "",
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
}) {
  return (
    <input
      type="range"
      className={className}
      value={value}
      aria-label={label}
      min={min}
      max={max}
      step={step}
      style={
        { "--progress": clamp((100 * (value - min)) / (max - min), 0, 100) + "%" } as React.CSSProperties
      }
      onChange={(e) => onChange(e.target.valueAsNumber)}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerUp={(e) => onCommit?.(e.currentTarget.valueAsNumber)}
      onPointerCancel={(e) => onCommit?.(e.currentTarget.valueAsNumber)}
      onKeyUp={(e) => {
        if (!e.ctrlKey && !e.metaKey && /^(Arrow|Home|End|Page)/.test(e.key))
          onCommit?.(e.currentTarget.valueAsNumber);
      }}
    />
  );
}
export function Numeric({
  label,
  value,
  min = -10000,
  max = 10000,
  step = 1,
  unit,
  prefix,
  onChange,
  onScrub,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  prefix?: string;
  onChange: (n: number) => void;
  onScrub?: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  function scrub(e: React.PointerEvent) {
    const input = field.current;
    if (e.button || !input || input.disabled || document.activeElement === input) return;
    e.preventDefault();
    let next = value,
      moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - e.clientX;
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      next = clamp(value + Math.round(dx / 2) * step * (ev.shiftKey ? 10 : 1), min, max);
      setDraft(String(+next.toFixed(2)));
      onScrub?.(next);
    };
    const stop = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      setDraft(null);
      if (!moved) input.focus();
      else onChange(ev.type === "pointercancel" ? value : next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }
  const formatted = String(+value.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0));
  return (
    <label className="numeric" title={label + " · Drag or type"} onPointerDown={scrub}>
      {prefix && <span>{prefix}</span>}
      <input
        ref={field}
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft ?? formatted}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          if (draft !== null && raw && Number.isFinite(+raw) && raw !== formatted)
            onChange(clamp(+raw, min, max));
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.currentTarget.value = formatted;
            setDraft(null);
            e.currentTarget.blur();
          }
          if (["ArrowDown", "ArrowUp"].includes(e.key)) {
            e.preventDefault();
            setDraft(null);
            onChange(clamp(value + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1) * step, min, max));
          }
        }}
      />
      {unit && <span className="unit">{unit}</span>}
    </label>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  icon: Icon,
  footer,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
  icon?: LucideIcon;
  footer?: React.ReactNode;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="rf-dialog-overlay" />
        <Dialog.Content
          className={"rf-modal" + (wide ? " rf-modal--wide" : "")}
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <div className="rf-modal-head">
            {Icon && <Icon size={19} className="accent" />}
            <Dialog.Title className="rf-modal-title">{title}</Dialog.Title>
            <Dialog.Close aria-label="Close dialog" className="icon">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="rf-modal-body">{children}</div>
          {footer && <div className="rf-modal-foot">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (b: boolean) => void;
}) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
      >
        <span />
      </button>
    </Tooltip>
  );
}
