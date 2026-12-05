import { ArrowLeft, ArrowRight, AudioLines, BookOpen, ClipboardCheck, Search, Sparkles } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { storagePrefix } from '../crypto/identity'
import type { Messages } from '../i18n'
import { Dialog } from './common'

const key = storagePrefix + 'onboarding-done'

export function shouldShowOnboarding() {
  try { return localStorage.getItem(key) !== '1' && !location.hash.replace(/^#\/?/, '') }
  catch { return false }
}

export function markOnboardingDone() {
  try { localStorage.setItem(key, '1') }
  catch { /* In this session the guide can still be dismissed. */ }
}

export function Onboarding({ open, t, close }: { open: boolean; t: Messages; close(): void }) {
  const [step, setStep] = useState(0)
  function finish() {
    close()
    setStep(0)
  }
  return <Dialog open={open} title={step ? t.guideTitle : t.welcomeTitle} closeLabel={t.close} onClose={finish}>
    <div class="ob-body pane-enter" key={step}>
      {step === 0 ? <>
        <div class="ob-hero"><span class="icon-badge"><Sparkles size={34} aria-hidden="true" /></span></div>
        <h2 class="ob-title">{t.welcomeTitle}</h2>
        <p>{t.welcomeIntro}</p>
        <p>{t.welcomeSample}</p>
      </> : <>
        <h2 class="ob-step-head"><Sparkles size={22} aria-hidden="true" />{t.guideTitle}</h2>
        <ul class="ob-features">
          <li><Search size={18} aria-hidden="true" />{t.guideBrowse}</li>
          <li><ClipboardCheck size={18} aria-hidden="true" />{t.guideAgreement}</li>
          <li><AudioLines size={18} aria-hidden="true" />{t.guideAi}</li>
        </ul>
      </>}
    </div>
    <footer class="ob-footer">
      <div class="ob-dots" aria-hidden="true"><span class={step === 0 ? 'active' : ''} /><span class={step === 1 ? 'active' : ''} /></div>
      <div class="actions">
        {step === 0 ? <>
          <button type="button" onClick={() => setStep(1)}>{t.guideTitle}<ArrowRight size={16} aria-hidden="true" /></button>
          <a class="button primary" href="#/sample" onClick={finish}><BookOpen size={16} aria-hidden="true" />{t.sample}</a>
        </> : <>
          <button type="button" class="icon-button" onClick={() => setStep(0)} aria-label={t.previous}><ArrowLeft size={16} aria-hidden="true" /></button>
          <a class="button" href="#/settings/ai" onClick={finish}>{t.aiConnection}</a>
          <a class="button primary" href="#/" onClick={finish}>{t.startBrowsing}<ArrowRight size={16} aria-hidden="true" /></a>
        </>}
      </div>
    </footer>
  </Dialog>
}
