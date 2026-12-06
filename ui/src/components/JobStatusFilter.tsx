// fork addition, see FORK_NOTES.md
import { useEffect, useState } from 'react';

const STORAGE_KEY = 'aitk_jobs_status_filter';
const OPTIONS = [
  { value: '', label: 'All' },
  { value: 'queued', label: 'Queued' },
  { value: 'running', label: 'Running' },
  { value: 'stopping', label: 'Stopping' },
  { value: 'completed', label: 'Completed' },
  { value: 'stopped', label: 'Stopped' },
  { value: 'error', label: 'Error' },
];

export function useJobStatusFilter() {
  const [statusFilter, setStatusFilter] = useState('');

  // read after mount: the server render has no localStorage
  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && OPTIONS.some(option => option.value === saved)) setStatusFilter(saved);
  }, []);

  const chooseStatusFilter = (value: string) => {
    setStatusFilter(value);
    localStorage.setItem(STORAGE_KEY, value);
  };

  return [statusFilter, chooseStatusFilter] as const;
}

export default function JobStatusFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex h-11 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md border border-gray-700 bg-gray-800 px-2 text-sm focus-within:border-blue-500 sm:h-8 sm:w-auto sm:flex-none">
      <span className="shrink-0 text-xs text-gray-400">Status</span>
      <select
        aria-label="Status"
        value={value}
        onChange={event => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-gray-800 text-sm text-gray-100 focus:outline-none sm:max-w-[9rem]"
      >
        {OPTIONS.map(option => (
          <option key={option.value || 'all'} value={option.value} className="bg-gray-900">
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
