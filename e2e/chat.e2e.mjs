// Two browser profiles sign an agreement, then the consumer chats with a mistl provider through mistai.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer } from 'vite'
import { randomRoom, startProvider } from './lib/mistl.mjs'
import { model, reply, startMockLlm } from './lib/mock-llm.mjs'

const wait = { timeout: 120_000 }
let llm, provider, web, browser, room, seller, buyer

async function openProfile(url) {
  const context = await browser.newContext()
  // Fixed language and no first-run guide, so that selectors stay stable.
  await context.addInitScript(() => {
    localStorage.setItem('tc-guild:v2:onboarding-done', '1')
    localStorage.setItem('tc-guild:v2:settings', JSON.stringify({ lang: 'en', theme: 'system' }))
  })
  const page = await context.newPage()
  page.setDefaultTimeout(wait.timeout)
  await page.goto(url)
  return page
}

async function send(text) {
  await buyer.locator('.chat textarea').fill(text)
  await buyer.locator('.chat button[type=submit]').click()
}

beforeAll(async () => {
  const name = process.env.E2E_PLAYWRIGHT || 'playwright'
  const { chromium } = await import(/* @vite-ignore */ name).catch(error => {
    throw new Error('Playwright is not available. See e2e/README.md.', { cause: error })
  })
  llm = await startMockLlm()
  room = randomRoom()
  provider = await startProvider(room, llm.baseUrl)
  web = await createServer({ server: { host: '127.0.0.1', port: 5199 }, logLevel: 'error' })
  await web.listen()
  browser = await chromium.launch({
    executablePath: process.env.E2E_CHROMIUM || undefined,
    // Both profiles and the daemon run on this machine; mDNS candidates may not resolve.
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  const url = web.resolvedUrls.local[0]
  seller = await openProfile(url + '#/new')
  buyer = await openProfile(url)
})

afterAll(async () => {
  await browser?.close()
  await web?.close()
  await provider?.stop()
  await llm?.close()
})

// The cases are consecutive steps of one agreement.
describe('agreement and mistai chat', () => {
  it('publishes an offer, signs the agreement and delivers the connection details', async () => {
    await seller.locator('[data-testid=offer-profile-form] input[name=name]').fill('E2E provider')
    await seller.getByTestId('offer-profile-save').click()
    await seller.locator('input[name=title]').fill('E2E offer')
    await seller.locator('textarea[name=description]').fill('Mock model for end-to-end tests')
    // Without an AI connection, the model ID and Room ID are entered by hand.
    await seller.getByTestId('offer-manual-entry').click()
    await seller.locator('input[name=model-name-0]').fill(model)
    await seller.locator('input[name=room]').fill(room)
    await seller.getByTestId('offer-save').click()
    await seller.waitForURL(/#\/offer\//)

    await buyer.goto(seller.url())
    await buyer.getByTestId('request-agreement').click()
    await buyer.getByTestId('confirm-agreement-action').click()

    await seller.goto(new URL('#/inbox', seller.url()).href)
    await seller.getByTestId('approve-request').click()
    await seller.getByTestId('confirm-agreement-action').click()

    await buyer.getByTestId('try-chat').waitFor()
  }, 400_000)

  it('gets a reply from the provider’s model', async () => {
    await buyer.getByTestId('try-chat').click()
    await send('hello')
    await buyer.locator('.conversation li', { hasText: reply }).waitFor()
    expect(llm.count).toBe(1)
  })

  // A browser peer has no verified DID, so no per-DID grant can apply to it (poc/README.md).
  // Allowlist mode must therefore keep it away from the model.
  it('does not reach the model from the browser once the provider requires a grant', async () => {
    await provider.run('authz', 'mode', 'ai', 'allowlist')
    await send('hello again')
    await buyer.locator('.chat [role=alert]').waitFor({ timeout: 150_000 })
    expect(llm.count).toBe(1)
  })
})
