// Tooltip on Radix: on hover and keyboard focus, on each side.
import { Info } from 'lucide-react'

import { Button } from './Button.jsx'
import { Tooltip } from './Tooltip.jsx'

export default { title: 'ui/Tooltip' }

export const Sides = () => (
  <div className="flex gap-6 pt-12">
    {['top', 'right', 'bottom', 'left'].map((side) => (
      <Tooltip key={side} content={`On the ${side}`} side={side}>
        <Button variant="secondary" iconOnly aria-label={`Info (${side})`}>
          <Info size={16} strokeWidth={1.75} />
        </Button>
      </Tooltip>
    ))}
  </div>
)
