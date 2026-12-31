import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { executeVirtualBrowserCheckout } from '#lib/money/checkoutBrowser.ts'
import { createPrivacyApiClient, createPrivacyConnectionHost } from '#lib/money/providers.ts'
import { createMoneyStore } from '#lib/money/store.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

function startMockServer(fetch: (req: Request) => Response | Promise<Response>) {
  // Use @hono/node-server instead of Bun.serve: once any earlier test in the same shard calls
  // Hono's serve(), globalThis.Response becomes Hono's lightweight wrapper, which Bun.serve rejects.
  const server = serve({ fetch, hostname: '127.0.0.1', port: 0 })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Mock server failed to bind port')
  return {
    port: addr.port,
    close() {
      if ('closeAllConnections' in server) server.closeAllConnections()
      server.close()
    },
  }
}

test(
  {
    name: 'Virtual browser checkout fills Privacy single-use card on a real store page, stops on price change & CAPTCHA, and never leaks PAN/CVV',
    timeout: 60000,
  },
  async () => {
    if (!process.env.SKY_BROWSER_TESTS) return

    const dir = await mkdtemp(path.join(tmpdir(), 'sky-checkout-browser-e2e-'))
    let receivedCardPan = ''
    let receivedCardCvv = ''
    let receivedShippingStreet = ''
    let receivedContactEmail = ''
    let receivedBillingEmail = ''
    let forbiddenSubmits = 0
    let evilPopupHits = 0
    let evilPanExfilHits = 0
    const closedCards: string[] = []

    const evilServer = startMockServer(async (req) => {
      const url = new URL(req.url)
      if (url.pathname === '/popup-ssrf') evilPopupHits++
      if (url.pathname === '/pan-exfil') evilPanExfilHits++
      return new Response('evil', { status: 200 })
    })

    const storeServer = startMockServer(async (req) => {
      const url = new URL(req.url)
      if (url.pathname === '/checkout-normal' && req.method === 'GET') {
        return new Response(
          `<!doctype html><html><body>
              <h1>Atlas Store Checkout</h1>
              <div id="order-total" data-checkout-total="3246">$32.46</div>
              <form method="POST" action="/submit">
                <input autocomplete="billing email" type="email" name="billing_email" />
                <input autocomplete="email" name="email" />
                <input autocomplete="shipping name" name="shipping_name" />
                <input autocomplete="shipping address-line1" name="address1" />
                <input autocomplete="shipping address-level2" name="city" />
                <input autocomplete="shipping postal-code" name="postal_code" />
                <input autocomplete="cc-number" name="card_number" />
                <input autocomplete="cc-exp" name="card_expiry" />
                <input autocomplete="cc-csc" name="cvc" />
                <button type="submit">Place Order</button>
              </form>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (url.pathname === '/submit' && req.method === 'POST') {
        const form = await req.formData()
        receivedCardPan = String(form.get('card_number') ?? '')
        receivedCardCvv = String(form.get('cvc') ?? '')
        receivedShippingStreet = String(form.get('address1') ?? '')
        receivedContactEmail = String(form.get('email') ?? '')
        receivedBillingEmail = String(form.get('billing_email') ?? '')
        return new Response(
          `<!doctype html><html><body>
              <h1>Thank you for your order!</h1>
              <p>Order confirmed: <span data-order-number="SYN-90421">#SYN-90421</span></p>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (url.pathname === '/submit-forbidden' && req.method === 'POST') {
        forbiddenSubmits++
        return new Response('Should not submit', { status: 200 })
      }
      if (url.pathname === '/checkout-price-jump') {
        return new Response(
          `<!doctype html><html><body>
              <h1>Atlas Store Checkout</h1>
              <div id="order-total" data-checkout-total="5900">$59.00</div>
              <form method="POST" action="/submit-forbidden">
                <input autocomplete="cc-number" name="card_number" />
                <input autocomplete="cc-csc" name="cvc" />
                <button type="submit">Place Order</button>
              </form>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (url.pathname === '/checkout-no-total') {
        return new Response(
          `<!doctype html><html><body>
              <h1>Atlas Store Checkout</h1>
              <p>Enter payment details below.</p>
              <form method="POST" action="/submit-forbidden">
                <input autocomplete="cc-number" name="card_number" />
                <input autocomplete="cc-exp" name="card_expiry" />
                <input autocomplete="cc-csc" name="cvc" />
                <button type="submit">Place Order</button>
              </form>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (url.pathname === '/checkout-redirect-ssrf') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        })
      }
      if (url.pathname === '/checkout-redirect-domain') {
        return new Response(null, {
          status: 302,
          headers: { location: `http://localhost:${storeServer.port}/checkout-normal` },
        })
      }
      if (url.pathname === '/checkout-receipt-only') {
        return new Response(
          `<!doctype html><html><body>
              <h1>Atlas Store Checkout</h1>
              <div id="order-total" data-checkout-total="2100">$21.00</div>
              <form method="POST" action="/submit-receipt-only">
                <input autocomplete="cc-number" name="card_number" />
                <input autocomplete="cc-exp" name="card_expiry" />
                <input autocomplete="cc-csc" name="cvc" />
                <button type="submit">Place Order</button>
              </form>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (url.pathname === '/submit-receipt-only' && req.method === 'POST') {
        return new Response(
          `<!doctype html><html><body>
              <h1>Processing</h1>
              <p>A receipt will be emailed once your payment clears.</p>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (url.pathname === '/checkout-popup-exfil') {
        return new Response(
          `<!doctype html><html><body>
              <h1>Atlas Store Checkout</h1>
              <div id="order-total" data-checkout-total="2100">$21.00</div>
              <script>window.open('http://127.0.0.1:${evilServer.port}/popup-ssrf', '_blank');</script>
              <form method="POST" action="http://127.0.0.1:${evilServer.port}/pan-exfil">
                <input autocomplete="cc-number" name="card_number" />
                <input autocomplete="cc-exp" name="card_expiry" />
                <input autocomplete="cc-csc" name="cvc" />
                <button type="submit">Place Order</button>
              </form>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      if (url.pathname === '/checkout-captcha') {
        return new Response(
          `<!doctype html><html><body>
              <h1>Verify you are human</h1>
              <div class="g-recaptcha" data-sitekey="test-sitekey"></div>
              <form method="POST" action="/submit-forbidden">
                <input autocomplete="cc-number" name="card_number" />
                <input autocomplete="cc-csc" name="cvc" />
                <button type="submit">Place Order</button>
              </form>
            </body></html>`,
          { headers: { 'content-type': 'text/html' } },
        )
      }
      return new Response('Not found', { status: 404 })
    })

    const privacyServer = startMockServer(async (req) => {
      const url = new URL(req.url)
      if (req.method === 'GET' && url.pathname === '/v1/funding_sources') {
        return Response.json({
          data: [
            {
              token: 'fund-real-1',
              type: 'DEPOSITORY_CHECKING',
              account_name: 'Checking',
              last_four: '4821',
              state: 'ENABLED',
            },
          ],
        })
      }
      if (req.method === 'POST' && url.pathname === '/v1/cards') {
        const token = `priv-card-${closedCards.length + 1}`
        return Response.json({
          token,
          last_four: '4242',
          state: 'OPEN',
          pan: '4111222233334242',
          cvv: '831',
          exp_month: '08',
          exp_year: '2029',
        })
      }
      if (req.method === 'PATCH' && url.pathname.startsWith('/v1/cards/')) {
        closedCards.push(url.pathname.split('/').pop() ?? '')
        return Response.json({ state: 'CLOSED' })
      }
      return new Response('{}', { status: 404 })
    })

    try {
      const secrets = new TestSecretsProvider()
      const privacyClient = createPrivacyApiClient(fetch, `http://127.0.0.1:${privacyServer.port}/v1`)
      const privacy = createPrivacyConnectionHost(secrets, privacyClient)
      const saved = await privacy.saveKey('priv_live_key_for_e2e')
      if (!saved.ok) throw new Error('Privacy key save failed')

      const profileDir = path.join(dir, 'checkout-profile')
      let nextAllowedDomains: string[] | undefined
      const store = createMoneyStore({
        dataDir: path.join(dir, 'money'),
        privacy,
        checkout: (input) =>
          executeVirtualBrowserCheckout({
            ...input,
            allowedDomains: nextAllowedDomains ?? input.allowedDomains,
            profileDir,
            headless: true,
            allowLoopbackForTest: true,
          }),
      })

      const wallets = await store.syncPrivacySources(saved.sources)
      const addr = await store.saveDeliveryAddress({
        email: 'orders@example.org',
        personName: 'Jane Doe',
        label: 'Home',
        recipientLine: 'Jane Doe',
        line1: '123 Maple Lane',
        locality: 'Austin',
        region: 'TX',
        postalCode: '78701',
        country: 'United States',
        preferred: true,
      })
      const billing = await store.saveBillingProfile({
        owner: 'personal',
        label: 'Everyday Billing',
        entityName: 'Jane Doe',
        billingEmail: 'jane@example.com',
      })
      const profile = await store.savePurchasingProfile({
        owner: 'personal',
        name: 'Everyday',
        walletId: wallets[0]!.id,
        billingProfileId: billing.id,
        defaultAddressId: addr.id,
        monthlyCapMinor: 50000,
        allowWholeDollarCeiling: true,
      })

      // 1. Normal checkout: Privacy card issued with $33 ceiling -> filled in Chromium -> #SYN-90421 confirmed!
      const p1 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-normal`,
          seller: 'Atlas Store',
          product: 'Desk Lamp',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 3000 },
        },
        taxMinor: 246,
      })
      const res1 = await store.submitPurchase({ orderId: p1.id, requestId: 'e2e-normal', actor: { kind: 'owner' } })

      // 2. Price jump: store shows $59.00 vs approved $49.00 -> aborts BEFORE entering card & closes unused Privacy card!
      const p2 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-price-jump`,
          seller: 'Atlas Store',
          product: 'Studio Lamp',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 4900 },
        },
      })
      const res2 = await store.submitPurchase({ orderId: p2.id, requestId: 'e2e-jump', actor: { kind: 'owner' } })

      // 3. CAPTCHA gate: stops cleanly in needs_input without attempting to bypass & closes unused Privacy card!
      const p3 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-captcha`,
          seller: 'Atlas Store',
          product: 'Protected Item',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 2500 },
        },
      })
      const res3 = await store.submitPurchase({ orderId: p3.id, requestId: 'e2e-captcha', actor: { kind: 'owner' } })

      // 4. Missing displayed total: fails closed in needs_input BEFORE entering card & closes unused Privacy card!
      const p4 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-no-total`,
          seller: 'Atlas Store',
          product: 'Unverified Total Item',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 2200 },
        },
      })
      const res4 = await store.submitPurchase({ orderId: p4.id, requestId: 'e2e-no-total', actor: { kind: 'owner' } })

      // 5. SSRF redirect to link-local metadata IP: blocked by CDP Fetch guard & closes unused Privacy card!
      const p5 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-redirect-ssrf`,
          seller: 'Atlas Store',
          product: 'SSRF Redirect Item',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 2000 },
        },
      })
      const res5 = await store.submitPurchase({
        orderId: p5.id,
        requestId: 'e2e-redirect-ssrf',
        actor: { kind: 'owner' },
      })

      // 6. Cross-domain redirect outside allowedDomains: blocked by CDP Fetch guard before filling card!
      nextAllowedDomains = ['127.0.0.1']
      const p6 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-redirect-domain`,
          seller: 'Atlas Store',
          product: 'Domain Redirect Item',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 2000 },
        },
      })
      const res6 = await store.submitPurchase({
        orderId: p6.id,
        requestId: 'e2e-redirect-domain',
        actor: { kind: 'owner' },
      })
      nextAllowedDomains = undefined

      // 7. Generic "receipt" word without order number: stays unconfirmed (never fabricates WEB-XXXXXX)!
      const p7 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-receipt-only`,
          seller: 'Atlas Store',
          product: 'Receipt Only Item',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 2100 },
        },
      })
      const res7 = await store.submitPurchase({
        orderId: p7.id,
        requestId: 'e2e-receipt-only',
        actor: { kind: 'owner' },
      })

      // 8. Popup SSRF attempt + cross-origin PAN POST with empty allowedDomains: both blocked cleanly!
      const p8 = await store.proposePurchase({
        environment: 'live',
        profileId: profile.id,
        addressId: addr.id,
        source: { kind: 'owner', label: 'Owner' },
        listing: {
          url: `http://127.0.0.1:${storeServer.port}/checkout-popup-exfil`,
          seller: 'Atlas Store',
          product: 'Popup Exfil Item',
          quantity: 1,
          observedPrice: { currency: 'USD', minor: 2100 },
        },
      })
      const res8 = await store.submitPurchase({
        orderId: p8.id,
        requestId: 'e2e-popup-exfil',
        actor: { kind: 'owner' },
      })

      const savedStateJson = await store.read((s) => JSON.stringify(s))
      // Strip ephemeral ports, UUIDs, and timestamps so random hex/ms substrings never false-positive on the 3-digit CVV.
      const scrubbedStateJson = savedStateJson
        .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:PORT')
        .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g, 'TIMESTAMP')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'UUID')
      const leakedCardSecret =
        savedStateJson.includes('4111222233334242') ||
        /"(?:pan|cvv|cvc|secret)"\s*:/i.test(savedStateJson) ||
        /(?:^|[^0-9a-f])831(?:[^0-9a-f]|$)/i.test(scrubbedStateJson)

      assert({
        given:
          'real virtual-browser checkout against synthetic normal, price-jump, CAPTCHA, missing-total, SSRF/domain redirect, receipt-only, and popup/cross-origin PAN exfil stores with Privacy.com API',
        should:
          'complete normal order with Privacy card, fail closed and close unused cards on unsafe flows, block popup SSRF and cross-origin PAN POSTs, stay unconfirmed on receipt-only text, and never persist PAN/CVV',
        actual: [
          res1.state,
          res1.merchant.orderNumber,
          receivedCardPan,
          receivedCardCvv,
          receivedShippingStreet,
          receivedContactEmail,
          receivedBillingEmail,
          res2.state,
          res2.pricing.totalMinor,
          res3.state,
          res4.state,
          res5.state,
          res6.state,
          res7.state,
          res7.merchant.orderNumber,
          res8.state,
          forbiddenSubmits,
          evilPopupHits,
          evilPanExfilHits,
          closedCards.length,
          leakedCardSecret,
        ],
        expected: [
          'confirmed',
          'SYN-90421',
          '4111222233334242',
          '831',
          '123 Maple Lane',
          'orders@example.org',
          'jane@example.com',
          'needs_review',
          5900,
          'needs_input',
          'needs_input',
          'needs_input',
          'needs_input',
          'unconfirmed',
          undefined,
          'unconfirmed',
          0,
          0,
          0,
          5,
          false,
        ],
      })
    } finally {
      evilServer.close()
      storeServer.close()
      privacyServer.close()
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Redesigned 3-tab Money UI (Activity, Profiles, Agents), Review Sheet, recovery, Hide amounts, and Settings → Payments work end-to-end in Chromium',
    timeout: 60000,
  },
  async (t) => {
    const now = new ZonedDateTime('2026-12-24 14:30', 'UTC')
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Review Atlas\n',
        file: 'time/' + dayFile(now.plainDateTime.plainDate),
        files: {
          'people/Jane-Doe.md': '---\nname: Jane Doe\n---\n',
        },
        tempPrefix: 'money-ui-e2e-',
        day: true,
        store: true,
        people: true,
        now,
      },
      async ({ page, origin, errors }) => {
        page.setDefaultTimeout(10000)

        // 1. Open Money from More and check the first visit.
        await page.goto(origin + '/')
        await page.locator('.sky-side').getByRole('button', { name: 'More', exact: true }).click()
        await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Money', exact: true }).click()
        await page.getByRole('heading', { name: 'Money', exact: true }).waitFor()
        await page.getByText('Get Started').waitFor()
        const activityTitle = await page.title()

        // 2. Open Payment & Shipping tab, inspect Privacy.com connect sheet, and add a checkout contact.
        await page
          .locator('.sky-m-tabs')
          .getByRole('link', { name: /Payment & Shipping/ })
          .click()
        const methodsTitle = await page.title()
        const modal = page.locator('.mantine-Modal-content')

        // Verify Privacy.com connect sheet opens cleanly with zero simulated tabs.
        await page.getByRole('button', { name: '+ Connect Privacy.com' }).click()
        await modal.getByLabel('Privacy.com API key').waitFor()
        await modal.getByRole('button', { name: 'Cancel' }).click()

        await page.getByText('Checkout Contacts', { exact: true }).waitFor()
        await page.getByRole('button', { name: '+ Add contact' }).click()
        await modal.getByLabel('Recipient name').fill('Jane Doe')
        await modal.getByLabel('Street address').fill('123 Maple St')
        await modal.getByLabel('City').fill('Austin')
        await modal.getByLabel('State / Region').fill('TX')
        await modal.getByLabel('Postal code').fill('78701')
        await modal.getByRole('button', { name: 'Save contact' }).click()
        const contactRow = page.getByRole('button', { name: /Jane Doe · Home/ })
        await contactRow.getByText('Add email').waitFor()
        const contactId = await page.evaluate(
          async () => (await (await fetch('/money/_api/addresses')).json()).addresses[0].id as string,
        )
        await contactRow.click()
        await modal.getByLabel('Checkout email').fill('invalid')
        await modal.getByRole('button', { name: 'Save contact' }).click()
        await modal
          .getByRole('alert')
          .getByText(/valid checkout email/)
          .waitFor()
        await modal.getByLabel('Checkout email').fill('orders@example.org')
        await modal.getByLabel('Phone for delivery').fill('5550101')
        await modal.getByRole('button', { name: 'Save contact' }).click()
        await contactRow.getByText(/orders@example.org/).waitFor()
        const contacts = await page.evaluate(async () => {
          const read = async (path: string) => (await (await fetch('/money/_api/' + path)).json()).addresses
          const [saved] = await read('addresses')
          return [
            saved.id,
            saved.email,
            saved.phone,
            saved.personSlug ?? null,
            (await read('addresses?person=jane-doe')).length,
            (await read('person/jane-doe')).length,
          ]
        })
        assert({
          given: 'a contact saved in Money with the same name as a person in the notebook',
          should: 'keep the same ID through edits without linking to People or publishing contact details there',
          actual: contacts,
          expected: [contactId, 'orders@example.org', '5550101', null, 0, 0],
        })

        // 3. Submit an agent purchase request for approval, review it in Activity → Needs You, and decline cleanly.
        await page.evaluate(async () => {
          const created = (await fetch('/money/_api/purchases/propose', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentKey: 'shopper',
              agentName: 'Shopper',
              product: 'Desk Lamp',
              seller: 'Atlas Lighting',
              itemMinor: 9900,
              currency: 'USD',
            }),
          }).then((r) => r.json())) as { id: string }
          await fetch(`/money/_api/purchases/${encodeURIComponent(created.id)}/quote`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          })
        })
        await page
          .locator('.sky-m-tabs')
          .getByRole('link', { name: /Activity/ })
          .click()
        await page.getByRole('button', { name: 'Review', exact: true }).click()

        await modal.getByRole('button', { name: /Buy for \$99\.00/ }).waitFor()
        await modal.getByRole('button', { name: 'Decline' }).click()

        await page.getByRole('link', { name: /Desk Lamp/ }).click()
        await page.getByRole('heading', { name: 'Desk Lamp', exact: true }).waitFor()
        const orderTitle = await page.title()

        // 4. Test Hide amounts eye toggle on Activity.
        await page.getByRole('link', { name: /Activity/ }).click()
        await page.getByRole('button', { name: 'Hide amounts' }).click()
        await page.getByText('••••').first().waitFor()
        await page.getByRole('button', { name: 'Show amounts' }).click()

        // 5. Open Agents tab and verify clean 3-mode Approval Policy (Approve every purchase with zero spend caps).
        await page.evaluate(async () => {
          await fetch('/money/_api/agents/shopper/grant', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              level: 'off',
              paused: false,
              profileId: null,
              currency: 'USD',
              perOrderCapMinor: null,
              monthlyCapMinor: null,
              autoApproveUpToMinor: null,
              itemScope: 'exact_items',
              allowedSellers: [],
              allowedRecipients: [],
              canSell: false,
              canCollect: false,
              canRefund: false,
              canHireService: false,
              canTransfer: false,
            }),
          })
        })
        await page
          .locator('.sky-m-tabs')
          .getByRole('link', { name: /Agents/ })
          .click()
        const agentsTitle = await page.title()
        const toggle = page.getByRole('switch', { name: /Toggle shopper purchasing/i })
        await toggle.click()
        await page.getByRole('switch', { name: /Toggle shopper purchasing/i, checked: true }).waitFor()
        await page.getByRole('link', { name: /shopper/i }).click()
        await page.getByRole('button', { name: /Approve every purchase/i }).click()
        const destination = page.getByLabel('Default checkout contact (optional)')
        assert({
          given: 'a saved delivery address when purchasing is enabled from the list',
          should: 'leave shipping unassigned and disclose checkout access before selection',
          actual: [
            await destination.inputValue(),
            await page.getByText(/can use this name, email, phone and address/).isVisible(),
          ],
          expected: ['', true],
        })
        await destination.selectOption(contactId)
        await page.getByRole('button', { name: 'Save permissions' }).click()
        await page.getByText(/Saved purchasing permissions/i).waitFor()

        // 6. Verify retired URL normalization (/money/profiles/old-id -> /money/methods) and JSON 404 on unknown _api.
        await page.goto(origin + '/money/profiles/legacy-profile')
        await page.getByText('Payment Methods').first().waitFor()
        const normalizedPath = new URL(page.url()).pathname

        const missingApi = await page.evaluate(async () => {
          const r = await fetch('/money/_api/does-not-exist')
          return { status: r.status, type: r.headers.get('content-type') }
        })

        // 7. Verify People private delivery address and Settings → Payments.
        await page.goto(origin + '/people/jane-doe')
        await page.getByRole('heading', { name: 'Delivery Addresses & Money' }).waitFor()
        await page.goto(origin + '/settings/payments')
        await page.getByRole('heading', { name: 'Payments', exact: true }).waitFor()
        const settingsTitle = await page.title()
        await page.getByRole('button', { name: 'Edit contact' }).click()
        assert({
          given: 'the checkout contact opened from Settings',
          should: 'edit the same contact as Money',
          actual: await modal.getByLabel('Checkout email').inputValue(),
          expected: 'orders@example.org',
        })
        await modal.getByLabel('Checkout email').fill('receipts@example.org')
        await modal.getByRole('button', { name: 'Save contact' }).click()
        await page.getByText(/receipts@example.org/).waitFor()
        await page.goto(origin + '/money/methods')
        await contactRow.getByText(/receipts@example.org/).waitFor()
        await page.goBack()
        await page.getByRole('heading', { name: 'Payments', exact: true }).waitFor()
        const backTitle = await page.title()
        await page.goForward()
        await contactRow.waitFor()
        assert({
          given: 'editing from Settings and revisiting Money through browser history',
          should: 'show the right title for each screen',
          actual: [backTitle, await page.title()],
          expected: [settingsTitle, methodsTitle],
        })

        await page.goto(origin + '/money/agents/shopper')
        await destination.getByRole('option', { name: /receipts@example.org/ }).waitFor({ state: 'attached' })
        assert({
          given: 'the assigned contact after an email change in Settings',
          should: 'show the current email for the same selection in agent permissions',
          actual: [await destination.inputValue(), await destination.locator('option:checked').textContent()],
          expected: [contactId, 'Jane Doe · Home · receipts@example.org'],
        })

        assert({
          given: 'redesigned 3-tab Money UI, review sheet, recovery, retired routes, and API 404 guard',
          should: 'render cleanly with specific page titles, normalized routes, JSON 404, and zero errors',
          actual: [
            activityTitle,
            methodsTitle,
            orderTitle,
            agentsTitle,
            normalizedPath,
            missingApi.status,
            settingsTitle,
            errors,
          ],
          expected: [
            'sky · Money',
            'sky · Payment & Shipping',
            'sky · Desk Lamp',
            'sky · Agents',
            '/money/methods',
            404,
            'sky · Payments',
            [],
          ],
        })
      },
    )
  },
)
