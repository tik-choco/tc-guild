import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import type { Messages } from '../i18n'

export function Heading({ title, children }: { title: string; children?: ComponentChildren }) {
  return <header class="page-heading"><h1>{title}</h1>{children}</header>
}

export function CopyField({ value, label, t }: { value: string; label: string; t: Messages }) {
  const [copied, setCopied] = useState(false)
  return <div class="copy-field">
    <label>{label}<input value={value} readOnly onFocus={event => event.currentTarget.select()} /></label>
    {navigator.clipboard && <button type="button" onClick={() => {
      void navigator.clipboard.writeText(value).then(() => setCopied(true), () => setCopied(false))
    }}>{copied ? t.copied : t.copy}</button>}
  </div>
}
