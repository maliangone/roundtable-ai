import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Plus, Search } from "lucide-react";
import { useI18n } from "../i18n.tsx";

export interface ModelOption {
  value: string;
  label?: string;
  isDefault?: boolean;
}

interface ModelComboboxProps {
  value: string;
  options: Array<string | ModelOption>;
  defaultValue?: string;
  onChange: (value: string) => void;
  allowCustom?: boolean;
  placeholder?: string;
  className?: string;
  compact?: boolean;
  title?: string;
}

function normalizeForSearch(text: string): string {
  return text.toLowerCase().replace(/[._]/g, "-");
}

function matchesQuery(option: ModelOption, query: string): boolean {
  const q = query.trim();
  if (!q) return true;
  const tokens = normalizeForSearch(q).split(/\s+/).filter(Boolean);
  const haystack = normalizeForSearch(`${option.value} ${option.label ?? ""}`);
  return tokens.every((tok) => haystack.includes(tok));
}

export function ModelCombobox({
  value,
  options,
  defaultValue,
  onChange,
  allowCustom = true,
  placeholder,
  className = "",
  compact = false,
  title,
}: ModelComboboxProps) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightIdx, setHighlightIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const normalizedOptions = useMemo<ModelOption[]>(() => {
    const out: ModelOption[] = [];
    const seen = new Set<string>();
    for (const raw of options) {
      const opt: ModelOption = typeof raw === "string" ? { value: raw } : raw;
      if (seen.has(opt.value)) continue;
      seen.add(opt.value);
      out.push({
        value: opt.value,
        label: opt.label,
        isDefault: opt.isDefault ?? Boolean(defaultValue && opt.value === defaultValue),
      });
    }
    return out;
  }, [options, defaultValue]);

  const selectedOption = useMemo(
    () => normalizedOptions.find((o) => o.value === value) ?? null,
    [normalizedOptions, value]
  );

  const displayValue = selectedOption?.label ?? value;

  const filtered = useMemo(
    () => normalizedOptions.filter((opt) => matchesQuery(opt, query)),
    [normalizedOptions, query]
  );

  const trimmedQuery = query.trim();
  const hasExactMatch = useMemo(
    () =>
      normalizedOptions.some(
        (o) =>
          o.value.toLowerCase() === trimmedQuery.toLowerCase() ||
          (o.label && o.label.toLowerCase() === trimmedQuery.toLowerCase())
      ),
    [normalizedOptions, trimmedQuery]
  );
  const showCustom = Boolean(allowCustom && trimmedQuery && !hasExactMatch);
  const totalRows = filtered.length + (showCustom ? 1 : 0);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent | TouchEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      const activeIdx = filtered.findIndex((o) => o.value === value);
      setHighlightIdx(activeIdx >= 0 ? activeIdx : 0);
    }
  }, [open, query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector(`[data-idx="${highlightIdx}"]`) as HTMLElement | null;
    if (activeEl) {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [highlightIdx, open]);

  function selectValue(next: string) {
    onChange(next);
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
  }

  return (
    <div ref={containerRef} className={`relative ${className}`} title={title}>
      <div className="relative flex items-center">
        {open && (
          <Search
            className={`pointer-events-none absolute left-2 text-stone-400 ${
              compact ? "h-3 w-3" : "h-3.5 w-3.5"
            }`}
          />
        )}
        <input
          ref={inputRef}
          type="text"
          value={open ? query : displayValue}
          onFocus={() => {
            setOpen(true);
            setQuery("");
          }}
          onClick={() => {
            if (!open) {
              setOpen(true);
              setQuery("");
            }
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              setOpen(true);
              e.preventDefault();
              return;
            }
            if (!open) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              if (totalRows > 0) setHighlightIdx((i) => (i + 1) % totalRows);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              if (totalRows > 0) setHighlightIdx((i) => (i - 1 + totalRows) % totalRows);
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (highlightIdx < filtered.length && filtered[highlightIdx]) {
                selectValue(filtered[highlightIdx].value);
              } else if (showCustom) {
                selectValue(trimmedQuery);
              } else if (filtered.length === 1) {
                selectValue(filtered[0].value);
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
              setQuery("");
              inputRef.current?.blur();
            }
          }}
          placeholder={
            open
              ? displayValue || placeholder || tr("输入关键词搜索模型…", "Type to search models…")
              : placeholder || tr("选择或搜索模型…", "Select or search model…")
          }
          className={`w-full rounded-lg border border-stone-200 bg-white pr-7 text-stone-800 placeholder:text-stone-400 focus:border-stone-400 focus:outline-none ${
            open ? (compact ? "pl-6" : "pl-7") : "pl-2.5"
          } ${compact ? "py-1 text-[11px] font-medium" : "py-1 text-xs font-mono"}`}
        />
        <ChevronDown
          onMouseDown={(e) => {
            e.preventDefault();
            if (open) {
              setOpen(false);
              setQuery("");
            } else {
              inputRef.current?.focus();
            }
          }}
          className={`absolute right-2 cursor-pointer text-stone-400 transition ${
            open ? "rotate-180 text-stone-700" : ""
          } ${compact ? "h-3 w-3" : "h-3.5 w-3.5"}`}
        />
      </div>

      {open && (
        <div
          ref={listRef}
          className="absolute left-0 right-0 z-50 mt-1 max-h-60 min-w-0 sm:min-w-[240px] overflow-y-auto rounded-xl border border-stone-200 bg-white p-1 shadow-xl"
        >
          {filtered.length === 0 && !showCustom ? (
            <div className="px-3 py-3 text-center text-xs text-stone-400">
              {tr("未找到匹配的模型", "No matching models")}
            </div>
          ) : (
            filtered.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlightIdx;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-idx={idx}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectValue(opt.value);
                  }}
                  onClick={() => selectValue(opt.value)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 sm:py-1.5 text-left text-xs transition cursor-pointer ${
                    isHighlighted
                      ? "bg-stone-100 text-stone-900"
                      : isSelected
                        ? "bg-stone-50 text-stone-900"
                        : "text-stone-700 hover:bg-stone-50"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Check
                      className={`h-3 w-3 shrink-0 ${
                        isSelected ? "text-emerald-600 opacity-100" : "opacity-0"
                      }`}
                    />
                    <span className={`truncate ${opt.label ? "" : "font-mono"}`}>
                      {opt.label ?? opt.value}
                    </span>
                  </span>
                  {opt.isDefault && (
                    <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 border border-emerald-200/70">
                      {tr("默认", "Default")}
                    </span>
                  )}
                </button>
              );
            })
          )}

          {showCustom && (
            <button
              type="button"
              data-idx={filtered.length}
              onMouseEnter={() => setHighlightIdx(filtered.length)}
              onMouseDown={(e) => {
                e.preventDefault();
                selectValue(trimmedQuery);
              }}
              onClick={() => selectValue(trimmedQuery)}
              className={`mt-0.5 flex w-full items-center gap-1.5 rounded-lg border-t border-stone-100 px-2.5 py-2 sm:py-1.5 text-left text-xs font-medium text-blue-700 transition cursor-pointer ${
                highlightIdx === filtered.length ? "bg-blue-50" : "hover:bg-blue-50/70"
              }`}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {tr(`使用自定义模型: "${trimmedQuery}"`, `Use custom model: "${trimmedQuery}"`)}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
