---
created: 2026-12-21
updated: 2026-12-23
---

# Browser tasks for account creation and checkout

**First milestone** — Complete this request on one supported website, even if Sky restarts after submitting the form.

> Create a free Atlas account with my work identity, save the login in 1Password, verify my email
> and check that I can sign in.

Start with a synthetic site, a test vault and a simulated mailbox.
Keep payment entry and the final purchase with the person until Sky can verify an order after losing the response.
The hardest case is a site that accepts a request just before the browser disconnects.
Sky must be able to find out what happened without submitting twice.

## What Sky can reuse

- The [private browser worker](../../../src/lib/browser/docs/README.md#credential-backed-tasks) preserves website sessions,
  fills saved logins and handles supported authenticator codes.
  Keep the selected Brave connection or Sky's persistent profile across retries.
  A saved session and permission to use a credential have separate lifetimes.
- The [credential providers](../../../src/lib/credentials/docs/README.md) can create vault items.
  The browser's sign-in flow handles existing logins and excludes new-password fields.
- The [agent broker](../../../src/lib/agents/broker/browser.ts) already supports restricted signup forms on approved sites.
  It uses a separate agent profile and accepts ordinary text fields.
  Reuse its [one-time approvals](../../../src/lib/agents/broker/dispatch.ts) and keep agent and owner access separate.
- [Checked downloads](../../../src/lib/browser/task/downloads.ts) use the
  [operation journal](../../../src/lib/computerUse/journal.ts) to recover interrupted file saves.
  A general [browser completion report](../../../src/lib/browser/task/outcome.ts) can still follow a successful click
  without evidence that an account or order exists.

## 1. Make website submissions recoverable

Start with a test that accepts a signup, drops the response and restarts Sky.
The test passes when Sky finds the account and the server has received exactly one submission.

- [ ] Give each signup or order a stable identity across retries and chats.
  Reserve it in the journal before submission and bind the attempt to the site, account and exact proposed change.
  A new chat or a changed price must still encounter any unresolved attempt for the same request.
- [ ] Enforce the [approval rules](../topics/computer-use/README.md#making-approval-meaningful) in the private worker
  for both browser drivers.
  Recheck the actual form and destination after a wait, then consume the approval once.
  Acknowledging a handoff allows Sky to inspect the page again.
  Ordinary clicks, pressing Enter and switching tools must never bypass a required approval.
- [ ] Add account and order evidence to [task results](../../../src/lib/computerUse/result.ts).
  Require the matching evidence before either the browser or the [chat plan](../../../src/service/handler/chat/plan.ts)
  marks that action complete.
  Keep a verified signup complete if checkout later fails.
- [ ] On restart, check the account or order history first.
  If the result is uncertain, return `partial`, preserve the pending attempt and block another submission.
  Tell the person what may have happened, where to check and which step is on hold.
  Retry only after establishing that the previous attempt had no effect and checking authorization again.

## 2. Create and verify a free account

- [ ] **Choose an identity.** Offer a personal or business identity from 1Password.
  Show the destination and requested fields locally, and ask only for missing information or an ambiguous choice.
  Keep provider references and preferences in Sky.
  Sky's [Keychain store](../../../src/lib/credentials/docs/README.md#keychain-compatibility) can be an explicit alternative
  for saved logins.
  Never silently switch vaults or identities.
  Fill only the approved fields on the reviewed site through the private worker.
- [ ] **Protect the new login.** Check for an existing account and offer sign-in if one exists.
  Generate a password privately, save it in the selected vault and confirm it can be recovered before submitting.
  Track the login as pending until the site confirms creation.
  If the vault write is uncertain, check for the item before creating another.
  Preserve an existing login if the site rejects signup.
- [ ] **Review signup.** Show the service, chosen identity, vault and any terms the site asks the person to accept.
  Stop if a free signup becomes a trial with automatic billing.
- [ ] **Verify the email.** Have the connected Gmail integration match a fresh message to the pending signup,
  expected sender and recipient.
  Pass the code or validated link directly to the private worker for one use on the expected site.
  Hand ambiguous messages, unexpected destinations, CAPTCHAs and unsupported challenges to the person in the browser.
- [ ] **Prove access.** Confirm the expected identity and verified email on the site's account page.
  Test a fresh sign-in with the saved login on the synthetic site without disturbing the person's browser sessions.
  Report account creation, email verification and successful sign-in separately.

Keep identity values, passwords, codes, verification links and payment details out of model inputs, screenshots,
task reports, traces and journal records.
Use opaque references for recovery and return only the status needed for the next step.

## 3. Add checkout in two stages

Use a test registrar as the first example.
An order can be paid while the domain registration is still pending.

- [ ] **Assisted checkout.** Prepare the cart and show the registrar, domain, registrant, term, add-ons,
  total due today, currency, renewal price and auto-renewal setting.
  Hand payment and submission to the person, then check the order and the domain list.
- [ ] **Approved purchase.** Bind one approval to the reviewed terms, destination and selected payment method.
  Invalidate it on any material change and explain what changed.
  Prefer an existing payment method at the merchant.
  For supported forms, let the private worker fill a payment method the person chooses from 1Password.
  Leave bank challenges and unsupported payment fields with the person.
- [ ] **Verify fulfillment.** Match the receipt to the order and amount.
  Confirm the domain, owning account, expiration and renewal setting in the registrar's dashboard.
  If only payment is confirmed, keep registration pending and never repeat the purchase.

## Acceptance tests

Run against synthetic services with fake credentials and payments.
Exercise both browser drivers and verify the number of submissions at the server.

| Scenario | Expected result |
| --- | --- |
| Free signup through first sign-in | One account, one saved login, verified email and matching signed-in identity. |
| Vault locked or save result unknown | No signup until the saved login can be recovered. No duplicate vault item. |
| Wrong recipient, stale code or unexpected link | Leave the message unused and explain how to continue. |
| Free signup changes to a paid trial | Pause before accepting terms or entering payment details. |
| Restart immediately after signup or payment | Read the site's records. A second chat cannot repeat the submission. |
| Price or renewal terms change during review | Require a fresh approval. No charge on the old terms. |
| Payment confirmed, registration pending | Report partial progress and check fulfillment without buying again. |
| Approval declined or task cancelled | Stop new actions. Preserve any pending attempt and existing browser sign-ins. |
| Inspect model inputs, traces, reports and recovery files | No secrets, identity values or payment details appear. |

## Effort estimate

Allow roughly **4–6 weeks** for one engineer familiar with Sky using Codex, targeting macOS, Brave, 1Password,
Gmail and a small set of supported sites.
Aim for a free signup demonstration in the first week.
The estimate includes recovery and testing.
Reliable operation across unfamiliar websites is a separate effort that could take several months.

| Work | Engineering days |
| --- | ---: |
| Identity selection and autofill | 1–2 |
| Password generation and vault storage | 1–2 |
| Account registration | 2–3 |
| Email verification | 2–3 |
| Transaction approval | 2–4 |
| Outcome verification and recovery | 3–5 |
| Payment autofill | 4–7 |
| Integration and interruption tests | 3–5 |

Revisit the estimate after the first site.
The main unknown is whether a site exposes enough account and order history to resolve a lost response.
Where it doesn't, keep the final action with the person.
