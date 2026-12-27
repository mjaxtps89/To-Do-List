import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import { cn } from '../../lib/utils.js'

const buttonVariants = cva(
  'ui-button inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-medium transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'ui-button-default bg-primary text-primary-foreground shadow-sm hover:opacity-90',
        destructive: 'ui-button-destructive bg-destructive text-destructive-foreground shadow-sm hover:opacity-90',
        outline: 'ui-button-outline border border-input bg-background hover:bg-accent hover:text-accent-foreground',
        secondary: 'ui-button-secondary bg-secondary text-secondary-foreground hover:opacity-85',
        ghost: 'ui-button-ghost hover:bg-accent hover:text-accent-foreground',
        link: 'ui-button-link text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'ui-button-md h-10 px-4 py-2',
        sm: 'ui-button-sm h-9 rounded-md px-3',
        lg: 'ui-button-lg h-11 rounded-md px-8',
        icon: 'ui-button-icon h-10 w-10',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export function Button({
  asChild = false,
  className,
  size,
  type = 'button',
  variant,
  ...props
}) {
  const Component = asChild ? Slot : 'button'

  return (
    <Component
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      type={type}
      {...props}
    />
  )
}
