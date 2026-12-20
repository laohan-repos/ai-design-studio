import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const variants = cva('inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50', {
  variants: { variant: {
    default: 'bg-primary text-primary-foreground shadow-[inset_0_1px_0_#ffffff26,0_1px_2px_#0064ce2e] hover:bg-[#056cd5] active:bg-[#005abb]',
    secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
    outline: 'border border-border bg-white shadow-[0_1px_2px_#00000008] hover:bg-gray-50 active:bg-gray-100',
    ghost: 'hover:bg-black/[.055] active:bg-black/[.09]', destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
  }, size: { default: 'h-9 px-4 py-1.5', sm: 'h-8 rounded-md px-3 text-[13px]', icon: 'h-9 w-9' } },
  defaultVariants: { variant: 'default', size: 'default' }
})
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof variants> { asChild?: boolean }
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild, ...props }, ref) => {
  const Comp = asChild ? Slot : 'button'
  return <Comp className={cn(variants({ variant, size, className }))} ref={ref} {...props} />
})
Button.displayName = 'Button'
