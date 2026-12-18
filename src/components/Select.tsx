import { useState, useRef, useEffect, useMemo, type ReactNode } from 'react';
import { Check, ChevronsUpDown, Search } from 'lucide-react';

interface Option {
  value: string;
  label: string;
  description?: string; // optional dim second line under the label (kept out of the trigger)
  icon?: ReactNode;     // optional small leading icon (SVG), shown in rows and the trigger
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  className?: string;
  maxHeight?: number;
  minWidth?: number;
  dropUp?: boolean; // Force dropdown to open upward
  searchable?: boolean; // show a filter box when there are many options
}

export function Select({ value, onChange, options, className = '', maxHeight = 200, minWidth, dropUp = false, searchable = false }: SelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [openDirection, setOpenDirection] = useState<'up' | 'down'>('down');
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find(o => o.value === value);
  // Show the search box only when it actually helps (many options).
  const showSearch = searchable && options.length > 8;
  const filteredOptions = useMemo(() => {
    if (!showSearch || !query.trim()) return options;
    const q = query.toLowerCase();
    return options.filter(o => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
  }, [options, query, showSearch]);
  
  // Width from longest option, but CAPPED so a very long model id (e.g.
  // "nvidia/nemotron-3-super-120b-a12b:free") can't blow out the layout.
  // The trigger + dropdown items truncate, so the container never needs to be wide.
  const longestLabel = options.reduce((max, opt) => opt.label.length > max.length ? opt.label : max, '');
  const calculatedMinWidth = minWidth || Math.min(Math.max(longestLabel.length * 8 + 40, 100), 240);

  // Close on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Determine dropdown direction based on available space
  useEffect(() => {
    if (isOpen && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      
      if (dropUp || (spaceBelow < maxHeight && spaceAbove > spaceBelow)) {
        setOpenDirection('up');
      } else {
        setOpenDirection('down');
      }
    }
  }, [isOpen, maxHeight, dropUp]);

  // Scroll to selected item when opened
  useEffect(() => {
    if (isOpen && dropdownRef.current) {
      const selectedEl = dropdownRef.current.querySelector('[data-selected="true"]');
      if (selectedEl) {
        selectedEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [isOpen]);

  const handleSelect = (optionValue: string) => {
    onChange(optionValue);
    setIsOpen(false);
    setQuery('');
  };

  return (
    <div ref={containerRef} className={`relative ${className}`} style={{ minWidth: calculatedMinWidth }}>
      <button
        type="button"
        onClick={() => { setIsOpen(!isOpen); setQuery(''); }}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        className={`w-full h-7 flex items-center justify-between gap-2 pl-2.5 pr-2 text-[13px] text-left text-ink bg-field border rounded-control shadow-control focus:outline-none transition-colors whitespace-nowrap ${
          isOpen ? 'border-accent ring-[3px] ring-accent/20' : 'border-line-strong hover:border-ink-3/50'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          {selectedOption?.icon && <span className="shrink-0 inline-flex text-ink-2">{selectedOption.icon}</span>}
          <span className="truncate">{selectedOption?.label || 'Select...'}</span>
        </span>
        <ChevronsUpDown size={13} className="flex-shrink-0 text-ink-2" />
      </button>

      {isOpen && (
        <div
          ref={dropdownRef}
          role="listbox"
          className={`absolute left-0 right-0 z-50 bg-field rounded-[8px] shadow-pop overflow-hidden flex flex-col p-1 ${
            openDirection === 'up' ? 'bottom-full mb-1 vt-pop-up' : 'top-full mt-1 vt-pop-down'
          }`}
          style={{ maxHeight }}
        >
          {showSearch && (
            <div className="flex items-center gap-1.5 px-2 py-1.5 mb-1 border-b border-line shrink-0">
              <Search size={13} className="text-ink-3 shrink-0" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search models…"
                className="w-full bg-transparent text-[12px] text-ink placeholder:text-ink-3 focus:outline-none"
              />
            </div>
          )}
          <div className="overflow-y-auto overflow-x-hidden">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-[12px] text-ink-3">No matches</div>
            ) : filteredOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                data-selected={option.value === value}
                // Chosen on release, like a native menu: a press that slips onto the next row
                // before letting go made no click at all (down and up on different rows), and
                // the menu just stayed open. Keyboard Enter/Space still arrive as a click.
                onPointerUp={(e) => { if (e.button === 0) handleSelect(option.value); }}
                onClick={(e) => { if (e.detail === 0) handleSelect(option.value); }}
                role="option"
                aria-selected={option.value === value}
                className={`group w-full pl-2.5 pr-2 py-1 rounded-[5px] text-left transition-colors ${
                  option.value === value ? 'bg-accent text-accent-on' : 'text-ink hover:bg-accent hover:text-accent-on'
                }`}
                title={option.description ? `${option.label} — ${option.description}` : option.label}
              >
                <span className="flex items-center gap-2 text-[13px] min-w-0">
                  {option.icon && <span className="shrink-0 inline-flex">{option.icon}</span>}
                  <span className="truncate flex-1">{option.label}</span>
                  {option.value === value && <Check size={13} className="shrink-0" />}
                </span>
                {option.description && (
                  <span className={`block text-[10.5px] leading-snug truncate ${
                    option.value === value ? 'text-accent-on/75' : 'text-ink-3 group-hover:text-accent-on/75'
                  }`}>
                    {option.description}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default Select;
