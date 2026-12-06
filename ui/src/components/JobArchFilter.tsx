// fork addition, see FORK_NOTES.md
import { useEffect, useMemo, useState } from 'react';
import classNames from 'classnames';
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

export default function JobArchFilter({
  options,
  value,
  onChange,
}: {
  options: ArchOption[];
  value: readonly string[];
  onChange: (value: string[]) => void;
}) {
  const toggle = (id: string) => {
    if (value.includes(id)) {
      onChange(value.filter(selected => selected !== id));
      return;
    }
    onChange([...value, id]);
  };

  return (
    <div
      role="group"
      aria-label="Architecture"
      className="no-scrollbar mb-3 flex w-full min-w-0 flex-nowrap gap-1 overflow-x-auto whitespace-nowrap"
    >
      <button
        type="button"
        aria-pressed={value.length === 0}
        onClick={() => onChange([])}
        className={classNames(
          'shrink-0 rounded-md px-2 py-1 text-xs sm:px-3 sm:text-sm',
          value.length === 0 ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200',
        )}
      >
        All
      </button>
      {options.map(option => {
        const pressed = value.includes(option.id);
        return (
          <button
            key={option.id || 'unknown'}
            type="button"
            aria-pressed={pressed}
            onClick={() => toggle(option.id)}
            className={classNames(
              'shrink-0 rounded-md px-2 py-1 text-xs sm:px-3 sm:text-sm',
              pressed ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200',
            )}
          >
            {option.label} {option.count}
          </button>
        );
      })}
    </div>
  );
}
