import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** A value in a grey box with a copy button (identifiers, server address). */
export default function CopyValue({ value, label = 'Скопіювати' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2 rounded-md bg-zinc-100 px-3 py-2">
      <code className="min-w-0 flex-1 break-all text-sm">{value}</code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 shrink-0"
        aria-label={label}
        title={label}
        onClick={() => {
          navigator.clipboard
            ?.writeText(value)
            .then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })
            .catch(() => undefined)
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  )
}
