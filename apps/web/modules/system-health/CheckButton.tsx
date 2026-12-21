'use client'

import { useFormStatus } from 'react-dom'
import { PrecisionButton } from '@/components/precision-ui/PrecisionUI'

export function CheckButton({ all = false }: { all?: boolean }) {
  const { pending } = useFormStatus()
  return <PrecisionButton type="submit" disabled={pending} aria-busy={pending}>
    {pending ? 'Checking…' : all ? 'Check all systems now' : 'Check now'}
  </PrecisionButton>
}
