import { Slot } from '@radix-ui/react-slot'
import { cn } from '../../lib/utils.js'

export function Card({ asChild = false, className, ...props }) {
  const Component = asChild ? Slot : 'div'

  return (
    <Component
      data-slot="card"
      className={cn('ui-card rounded-xl border bg-background text-foreground shadow-sm', className)}
      {...props}
    />
  )
}
