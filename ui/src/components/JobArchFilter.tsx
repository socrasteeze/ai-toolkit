// fork addition, see FORK_NOTES.md
import { useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { ChevronDown } from 'lucide-react';
import { ARCH_FILTER_STORAGE_KEY, ArchOption, parseStoredArchFilter, resolveArchSelection } from '@/utils/archFilter';

export function useJobArchFilter(presentIds: readonly string[]) {
  const [stored, setStored] = useState<string[]>([]);

  // Read after mount: the server render has no localStorage.
  useEffect(() => {
    try {
      setStored(parseStoredArchFilter(localStorage.getItem(ARCH_FILTER_STORAGE_KEY)));
    } catch {
      // The filter still works as All when browser storage is unavailable.
    }
  }, []);

  const value = useMemo(() => resolveArchSelection(stored, presentIds), [stored, presentIds]);

  const chooseArchFilter = (next: string[]) => {
    setStored(next);
    try {
      localStorage.setItem(ARCH_FILTER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Keep the choice for this mount when browser storage is unavailable.
    }
  };

  return [value, chooseArchFilter] as const;
}

function selectionLabel(options: readonly ArchOption[], value: readonly string[]): string {
  if (value.length === 0) return 'All';
  const labels = value.map(id => options.find(option => option.id === id)?.label || 'Unknown');
  if (labels.length === 1) return labels[0];
  return `${labels.length} selected`;
}

export default function JobArchFilter({
  options,
  value,
  onChange,
}: {
  options: ArchOption[];
  value: readonly string[];
  onChange: (value: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const summary = selectionLabel(options, value);
  const summaryTitle =
    value.length > 1
      ? value.map(id => options.find(option => option.id === id)?.label || 'Unknown').join(', ')
      : summary;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('click', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = (id: string) => {
    if (value.includes(id)) {
      onChange(value.filter(selected => selected !== id));
      return;
    }
    onChange([...value, id]);
  };

  return (
    <div ref={rootRef} className="relative min-w-0 flex-1 sm:flex-none">
      <button
        type="button"
        aria-label="Architecture"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={summaryTitle}
        onClick={() => setOpen(current => !current)}
        className="flex h-11 w-full min-w-0 items-center gap-2 overflow-hidden rounded-md border border-gray-700 bg-gray-800 px-2 text-sm text-gray-100 focus-visible:border-blue-500 focus-visible:outline-none sm:h-8 sm:w-auto"
      >
        <span className="shrink-0 text-xs text-gray-400">Architecture</span>
        <span className="min-w-0 flex-1 truncate text-left sm:max-w-[8rem] sm:flex-none">{summary}</span>
        <ChevronDown className={classNames('h-4 w-4 shrink-0 text-gray-400', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Architecture"
          aria-multiselectable="true"
          className="absolute right-0 z-40 mt-1 max-h-[min(18rem,calc(100vh-10rem))] w-[min(18rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-md border border-gray-700 bg-gray-900 py-1 shadow-lg"
        >
          <button
            type="button"
            role="option"
            aria-selected={value.length === 0}
            onClick={() => onChange([])}
            className={classNames(
              'flex min-h-11 w-full items-center px-3 text-left text-sm sm:min-h-8',
              value.length === 0 ? 'bg-gray-700 text-gray-100' : 'text-gray-300 hover:bg-gray-800',
            )}
          >
            All
          </button>
          {options.map(option => {
            const selected = value.includes(option.id);
            return (
              <button
                key={option.id || 'unknown'}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => toggle(option.id)}
                className={classNames(
                  'flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm sm:min-h-8',
                  selected ? 'bg-gray-700 text-gray-100' : 'text-gray-300 hover:bg-gray-800',
                )}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                <span className="shrink-0 text-gray-500">{option.count}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
