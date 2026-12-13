// Tab strip on Radix: role=tablist, arrow keys move between tabs, the active one is aria-selected.
// `tabs` is [{ key, label, content? }]; the caller owns the active key. With `content` the panel is rendered here
// (and wired by aria-controls); without it the caller renders the panel itself.
import * as RadixTabs from '@radix-ui/react-tabs'

import { cn } from '../../lib/utils.js'

export function Tabs({ tabs, active, onChange, className }) {
  return (
    <RadixTabs.Root value={active} onValueChange={onChange} className={className}>
      {/* Scrolls sideways on a phone rather than wrapping or widening the page. */}
      <RadixTabs.List className="flex gap-1 overflow-x-auto border-b border-border">
        {tabs.map((tab) => (
          <RadixTabs.Trigger
            key={tab.key}
            value={tab.key}
            // Radix always sets aria-controls to its panel's id; with no panel here (the caller renders it) that id is not in the
            // page, which axe reports as aria-valid-attr-value (critical). Passing undefined drops the attribute.
            {...(!tab.content && { 'aria-controls': undefined })}
            className={cn(
              '-mb-px min-h-touch shrink-0 border-b-2 px-4 py-2.5 text-sm md:min-h-0 font-medium transition-colors duration-fast',
              active === tab.key ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-text',
            )}
          >
            {tab.label}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {tabs.map(
        (tab) =>
          tab.content && (
            <RadixTabs.Content key={tab.key} value={tab.key} className="pt-4">
              {tab.content}
            </RadixTabs.Content>
          ),
      )}
    </RadixTabs.Root>
  )
}
