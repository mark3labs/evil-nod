import { useState } from 'react';
import { FilterChips } from '../ui/filter-chips';
import { SegmentedControl } from '../ui/segmented-control';
import { Tabs, TabsList } from '../ui/tabs';
import { CodeIcon, EyeIcon } from '../ui/icons';
import { Cell, Grid, Section, controlSizes } from './parts';

const viewOptions = [
  { value: 'preview', label: 'Preview', icon: <EyeIcon size="sm" aria-hidden="true" /> },
  { value: 'code', label: 'Code', icon: <CodeIcon size="sm" aria-hidden="true" /> },
] as const;
const filterOptions = [
  { value: 'login', label: 'Logins' },
  { value: 'card', label: 'Payments' },
] as const;
const tabItems = [
  { value: 'all', label: 'All', count: 12 },
  { value: 'running', label: 'Running', count: 2 },
  { value: 'done', label: 'Done' },
  { value: 'archived', label: 'Archived', disabled: true },
];

export function TabsPage() {
  const [tab, setTab] = useState('all');
  return (
    <Section>
      {(['pills', 'underline'] as const).flatMap((variant) =>
        (['sm', 'md'] as const).map((size) => (
          <Cell key={`${variant}-${size}`} label={`${variant} · ${size} · counts · disabled tab`}>
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList
                label={`Tabs ${variant} ${size}`}
                items={tabItems}
                variant={variant}
                size={size}
              />
            </Tabs>
          </Cell>
        )),
      )}
    </Section>
  );
}

export function SegmentedControlPage() {
  const [view, setView] = useState<'preview' | 'code'>('preview');
  return (
    <Section>
      {controlSizes.map((size) => (
        <Cell key={size} label={size}>
          <SegmentedControl
            aria-label={`View, ${size}`}
            size={size}
            value={view}
            options={viewOptions}
            onValueChange={setView}
          />
        </Cell>
      ))}
      <Grid>
        <Cell label="Icon only">
          <SegmentedControl
            aria-label="Icon view"
            iconOnly
            value={view}
            options={viewOptions}
            onValueChange={setView}
          />
        </Cell>
        <Cell label="Disabled">
          <SegmentedControl
            aria-label="Disabled view"
            disabled
            value="preview"
            options={viewOptions}
            onValueChange={setView}
          />
        </Cell>
      </Grid>
    </Section>
  );
}

export function FilterChipsPage() {
  const [filter, setFilter] = useState<'login' | 'card' | null>(null);
  return (
    <Section>
      <FilterChips
        label="Show one type"
        value={filter}
        options={filterOptions}
        onValueChange={setFilter}
      />
    </Section>
  );
}
