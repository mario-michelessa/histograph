import { Popover } from '@radix-ui/themes';
import { Palette as PaletteIcon, Pin } from 'lucide-react';
import { useState } from 'react';
import { categoryColor, compact, PALETTES } from './model';
import type { Palette } from './model';

export const CATEGORY_DRAG_TYPE = 'application/x-histograph-category';

export function PaletteMenu({ palette, dark, onChange }: {
  palette: Palette;
  dark: boolean;
  onChange: (value: Palette) => void;
}) {
  return <Popover.Root>
    <Popover.Trigger>
      <button type="button" className="palette-trigger" aria-label="Color maps">
        <PaletteIcon size={16} /> Colors
      </button>
    </Popover.Trigger>
    <Popover.Content className="palette-popover" size="1" align="end" aria-label="Color maps">
      {(Object.keys(PALETTES) as Palette[]).map(name =>
        <Popover.Close key={name}>
          <button type="button" className="palette-option" aria-pressed={name === palette} onClick={() => onChange(name)}>
            <span>{name}</span>
            <span className="palette-preview" aria-hidden="true">
              {PALETTES[name].slice(0, 6).map((_, index) =>
                <i key={index} style={{ backgroundColor: categoryColor(index, false, dark, name) }} />
              )}
            </span>
          </button>
        </Popover.Close>
      )}
    </Popover.Content>
  </Popover.Root>;
}

export function ColorSwatch({ name, color, resettable, onChange, onReset }: {
  name: string;
  color: string;
  resettable: boolean;
  onChange: (color: string) => void;
  onReset: () => void;
}) {
  return <Popover.Root>
    <Popover.Trigger>
      <button type="button" className="legend-swatch" aria-label={`Change color for ${name}`} title={`Change color for ${name}`}>
        <i style={{ backgroundColor: color }} />
      </button>
    </Popover.Trigger>
    <Popover.Content className="swatch-popover" size="1" align="start" aria-label={`Color for ${name}`}>
      <input type="color" aria-label={`Color for ${name}`} value={color} onChange={event => onChange(event.target.value)} />
      <button type="button" className="legend-menu-button" disabled={!resettable} onClick={onReset}>Reset color</button>
    </Popover.Content>
  </Popover.Root>;
}

export function OtherMenu({ groups, onSelect, onRestore }: {
  groups: { id: number; name: string; count: number; selected: boolean }[];
  onSelect: (id: number, add: boolean) => void;
  onRestore: (id: number) => void;
}) {
  const [query, setQuery] = useState('');
  const matches = groups.filter(group => group.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <Popover.Root onOpenChange={open => { if (!open) setQuery(''); }}>
    <Popover.Trigger>
      <button type="button" className="expand" aria-label="Expand other categories">⋯</button>
    </Popover.Trigger>
    <Popover.Content className="other-popover" size="1" side="right" align="end" sideOffset={8} aria-label="Other categories">
      <input className="other-search" type="search" placeholder="Search categories" aria-label="Search other categories"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="other-menu-list">
        {matches.length === 0 && <p>No matching categories</p>}
        {matches.map(({ id, name, count, selected }) =>
          <div className="other-menu-row" key={id} draggable onDragStart={event => {
            event.dataTransfer.setData(CATEGORY_DRAG_TYPE, String(id));
            event.dataTransfer.effectAllowed = 'move';
          }}>
            <button type="button" className="other-menu-select" aria-pressed={selected} title={name}
              onClick={event => onSelect(id, event.shiftKey || event.ctrlKey || event.metaKey)}>
              <span>{name}</span><small>{compact(count)}</small>
            </button>
            <button type="button" className="legend-menu-button icon-control" aria-label={`Restore ${name}`} title={`Restore ${name} to the legend`}
              onClick={() => onRestore(id)}><Pin size={14} /></button>
          </div>
        )}
      </div>
    </Popover.Content>
  </Popover.Root>;
}
