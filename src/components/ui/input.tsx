import * as React from 'react'
import { cn } from '@/lib/utils'
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => <input ref={ref} className={cn('flex h-9 w-full rounded-md border border-input bg-white px-3 py-2 text-[13px] outline-none placeholder:text-muted-foreground focus:ring-[3px] focus:ring-blue-500/20 focus:border-blue-500 disabled:opacity-50', className)} {...props} />)
Input.displayName = 'Input'
