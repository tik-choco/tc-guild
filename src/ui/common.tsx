import type { ComponentChildren } from 'preact'
import { Check, CircleAlert, CircleCheck, Copy, X } from 'lucide-preact'
import type { LucideIcon } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Messages } from '../i18n'

export function Heading({ title, children }: { title: string; children?: ComponentChildren }) {
  return <header class="page-heading"><h1>{title}</h1>{children}</header>
}

export function EmptyState({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ComponentChildren }) {
  return <section class="empty panel">
    <span class="icon-badge"><Icon size={24} aria-hidden="true" /></span>
    <h2>{title}</h2>
    {children}
  </section>
}

export function Dialog({ open, title, closeLabel, onClose, children }: {
  open: boolean; title: string; closeLabel: string; onClose(): void; children?: ComponentChildren
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (open) dialog.current?.showModal()
    else dialog.current?.close()
  }, [open])
  return <dialog ref={dialog} class="ob-card" aria-label={title} onCancel={event => { event.preventDefault(); onClose() }}>
    <button type="button" class="ob-close icon-button" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
      <X size={18} aria-hidden="true" />
    </button>
    {children}
  </dialog>
}

export function Toast({ text, error, closeLabel, close }: { text: string; error?: boolean; closeLabel: string; close(): void }) {
  const Icon = error ? CircleAlert : CircleCheck
  return <div class={error ? 'toast' : 'toast toast-success'}>
    <div role={error ? 'alert' : 'status'}><Icon size={18} aria-hidden="true" /><span>{text}</span></div>
    <button type="button" class="icon-button" onClick={close} aria-label={closeLabel}><X size={17} aria-hidden="true" /></button>
  </div>
}

export function CopyField({ value, label, t }: { value: string; label: string; t: Messages }) {
  return <div class="copy-field">
    <label>{label}<input value={value} readOnly onFocus={event => event.currentTarget.select()} /></label>
    <CopyButton value={value} label={label} t={t} />
  </div>
}

export function CopyButton({ value, label, t, compact }: { value: string; label: string; t: Messages; compact?: boolean }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  if (!navigator.clipboard) return null
  const Icon = copied ? Check : Copy
  const action = copied ? t.copied : t.copyLabel.replace('{label}', label)
  return <button type="button" class={compact ? 'icon-button copy-compact' : undefined} aria-label={action} title={action}
    onClick={() => { void navigator.clipboard.writeText(value).then(() => setCopied(true), () => setCopied(false)) }}>
    {compact ? <Icon size={15} aria-hidden="true" /> : copied ? t.copied : t.copy}
  </button>
}
