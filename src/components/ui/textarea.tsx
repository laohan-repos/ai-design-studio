import * as React from 'react'
import { cn } from '@/lib/utils'
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) => <textarea ref={ref} className={cn('flex min-h-[90px] w-full rounded-md border border-input bg-white px-3 py-2 text-[13px] outline-none placeholder:text-muted-foreground focus:ring-[3px] focus:ring-blue-500/20 focus:border-blue-500 disabled:opacity-50', className)} {...props} />)
Textarea.displayName = 'Textarea'
