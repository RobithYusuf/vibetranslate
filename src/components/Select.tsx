import { useState, useRef, useEffect, useMemo, type ReactNode } from 'react';
import { Check, ChevronsUpDown, Search } from 'lucide-react';
import { useI18n } from '@/i18n';

interface Option {
  value: string;
  label: string;
  description?: string; // optional dim second line under the label (kept out of the trigger)
  icon?: ReactNode;     // optional small leading icon (SVG), shown in rows and the trigger
  group?: string;       // a heading is drawn above the first option of each group
  badge?: ReactNode;    // small tag after the label, in the menu only
  note?: string;        // a few dim words after the label, on the same line, in the menu only
  aside?: ReactNode;    // right-aligned status in the menu row (size, "Downloaded")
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
  placeholder?: string; // shown while nothing is chosen
  ariaLabel?: string;   // what is chosen here, when no visible label says it
  menuWidth?: number | 'fit'; // the menu can be wider than the trigger, or as wide as its longest name; it then lines up on the right
}

export function Select({ value, onChange, options, className = '', maxHeight = 200, minWidth, dropUp = false, searchable = false, menuWidth, placeholder, ariaLabel }: SelectProps) {
  const { t } = useI18n();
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
        aria-label={ariaLabel && `${ariaLabel}: ${selectedOption?.label ?? ''}`}
        aria-expanded={isOpen}
        className={`w-full h-7 flex items-center justify-between gap-2 pl-2.5 pr-2 text-[13px] text-left text-ink bg-field border rounded-control shadow-control focus:outline-none transition-colors whitespace-nowrap ${
          isOpen ? 'border-accent ring-[3px] ring-accent/20' : 'border-line-strong hover:border-ink-3/50'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          {selectedOption?.icon && <span className="shrink-0 inline-flex text-ink-2">{selectedOption.icon}</span>}
          <span className="truncate">{selectedOption?.label || placeholder || t('selectNone')}</span>
        </span>
        <ChevronsUpDown size={13} className="flex-shrink-0 text-ink-2" />
      </button>

      {isOpen && (
        <div
          ref={dropdownRef}
          role="listbox"
          className={`absolute z-50 bg-field rounded-[10px] border border-line shadow-pop overflow-hidden flex flex-col p-1 ${
            menuWidth ? 'right-0' : 'left-0 right-0'
          } ${openDirection === 'up' ? 'bottom-full mb-1 vt-pop-up' : 'top-full mt-1 vt-pop-down'}`}
          style={{ maxHeight, ...(menuWidth === 'fit' ? { width: 'max-content', minWidth: '100%', maxWidth: 460 } : { width: menuWidth }) }}
        >
          {showSearch && (
            <div className="flex items-center gap-1.5 px-2 py-1.5 mb-1 border-b border-line shrink-0">
              <Search size={13} className="text-ink-3 shrink-0" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('selectSearch')}
                aria-label={t('selectSearch')}
                className="w-full bg-transparent text-[12px] text-ink placeholder:text-ink-3 focus:outline-none"
              />
            </div>
          )}
          <div className="overflow-y-auto overflow-x-hidden">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-[12px] text-ink-3">{t('selectNoMatch')}</div>
            ) : filteredOptions.map((option, i) => {
              const selected = option.value === value;
              const heading = option.group && option.group !== filteredOptions[i - 1]?.group ? option.group : null;
              return (
                <div key={option.value}>
                  {heading && (
                    <div className={`px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-ink-3 ${i === 0 ? 'pt-1.5' : 'pt-3'}`}>
                      {heading}
                    </div>
                  )}
                  <button
                    type="button"
                    data-selected={selected}
                    // Chosen on release, like a native menu: a press that slips onto the next row
                    // before letting go made no click at all (down and up on different rows), and
                    // the menu just stayed open. Keyboard Enter/Space still arrive as a click.
                    onPointerUp={(e) => { if (e.button === 0) handleSelect(option.value); }}
                    onClick={(e) => { if (e.detail === 0) handleSelect(option.value); }}
                    role="option"
                    aria-selected={selected}
                    // The chosen row is a soft tint with a check; hover is neutral. Two green rows
                    // (chosen + hovered) read as two selections, and white on green was hard to read.
                    className={`w-full pl-2.5 pr-2 py-1.5 rounded-[6px] text-left transition-colors ${
                      selected ? 'bg-accent/[0.13]' : 'hover:bg-ink/[0.07]'
                    }`}
                  >
                    <span className="flex items-center gap-2 text-[13px] min-w-0">
                      {option.icon && <span className={`shrink-0 inline-flex ${selected ? 'text-accent' : 'text-ink-2'}`}>{option.icon}</span>}
                      <span className={`truncate ${selected ? 'font-medium text-ink' : 'text-ink'}`}>{option.label}</span>
                      {option.badge && <span className="shrink-0">{option.badge}</span>}
                      {option.note && <span className="shrink-0 text-[11.5px] text-ink-3">{option.note}</span>}
                      <span className="flex-1" />
                      {option.aside && <span className="shrink-0 text-[11px] text-ink-3 tabular-nums">{option.aside}</span>}
                      {selected ? <Check size={14} className="shrink-0 text-accent" /> : <span className="w-[14px] shrink-0" />}
                    </span>
                    {option.description && (
                      <span className={`block text-[11.5px] leading-[1.4] text-ink-3 mt-0.5 ${option.icon ? 'pl-[22px]' : ''} ${menuWidth ? '' : 'truncate'}`}>
                        {option.description}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default Select;
