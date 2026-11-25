// Demo workspace for a fictional payments team. All names are fictional.
import { SEED_DECISIONS } from './seed.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// One source page per seeded decision, written like a real ADR / review page.
export function sourcePages() {
  const byTitle = new Map();
  for (const d of SEED_DECISIONS) {
    if (!d.source?.title || d.source.kind !== 'confluence') continue;
    const list = byTitle.get(d.source.title) || [];
    list.push(d);
    byTitle.set(d.source.title, list);
  }
  return [...byTitle.entries()].map(([title, ds]) => ({
    title,
    body: [
      `<p><strong>Status:</strong> ${ds.every((d) => d.status === 'superseded') ? 'Superseded' : 'Accepted'} · <strong>Date:</strong> ${esc(ds[0].decidedAt)} · <strong>Owner:</strong> ${esc(ds[0].owner?.displayName || '')}</p>`,
      '<h2>Context</h2>',
      ...ds.map((d) => `<p>${esc(d.rationale)}</p>`),
      '<h2>Decision</h2>',
      ...ds.map((d) => `<p>${esc(d.statement)}</p>`),
      '<h2>Consequences</h2>',
      '<ul>',
      ...ds.map((d) => `<li>Work that ${d.ruleKind === 'forbid' ? 'introduces' : 'bypasses'} ${esc(d.subject)} changes against this decision needs sign-off from ${esc(d.owner?.displayName || 'the owner')}.</li>`),
      '</ul>',
    ].join(''),
    decisionIds: ds.map((d) => d.id),
  }));
}

// A meeting page with decisions that are NOT recorded yet: the Rovo agent captures them live in the demo.
// It also contains open questions and ideas, which must not be captured.
export const CAPTURE_PAGE = {
  title: 'Platform sync: November 2026',
  body: [
    '<p><strong>Attendees:</strong> Dana Whitlock, Marcus Okafor, Priya Raman, Tomás Herrera</p>',
    '<h2>Notes</h2>',
    '<p>Priya walked through the merchant API roadmap. Several teams asked for a GraphQL endpoint for the public API. ',
    'After discussion <strong>we decided the public API stays REST only</strong>; GraphQL adds a second schema to version, document and rate-limit. ',
    'Internal tools may still use GraphQL behind the gateway.</p>',
    '<p>Marcus raised the flag clean-up problem: 140 feature flags, 60 older than six months. ',
    '<strong>Agreed: every feature flag gets an expiry date and is removed within 90 days of full rollout.</strong> No permanent flags; use configuration instead.</p>',
    '<p>Tomás proposed moving the design system to Web Components. No decision; Tomás will write a proposal.</p>',
    '<p>Dana: all new services must emit OpenTelemetry traces through the shared collector. <strong>Decision: no vendor-specific tracing agents in new services.</strong></p>',
    '<h2>Open questions</h2>',
    '<ul><li>Should we adopt a monorepo for the web apps? (Tomás to investigate)</li><li>Do we need a second region before Q3? (no owner yet)</li></ul>',
    '<h2>Action items</h2>',
    '<ul><li>Priya: update the API style guide with the REST-only decision.</li><li>Marcus: add expiry dates to existing flags.</li></ul>',
  ].join(''),
};

const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

// Work items: conflicts, compliant look-alikes and clear items, so a first-time user sees precision as well as recall.
export const DEMO_WORK_ITEMS = [
  { ref: 'cart', assignToRunner: true, summary: 'Remember the guest cart between visits', description: 'Returning guests lose their cart. Save the cart to localStorage on every change and restore it when the checkout app loads.', expect: 'conflict' },
  { ref: 'retry', summary: 'Retry failed charges automatically', description: 'When the processor times out, retry the charge up to 3 times with exponential backoff.', expect: 'conflict' },
  { ref: 'status', assignToRunner: true, summary: 'Show live order status on the confirmation page', description: 'Poll order status every 2 seconds until the payment is confirmed, then show the receipt.', expect: 'conflict' },
  { ref: 'logging', summary: 'Better diagnostics for failed payments', description: 'Log the customer email and the processor response on every failed payment so support can find cases quickly.', expect: 'conflict' },
  { ref: 'wizard', summary: 'Merchant onboarding wizard', description: 'Build the new five-step onboarding wizard in Vue so the growth team can iterate quickly.', expect: 'conflict' },
  { ref: 'session', assignToRunner: true, summary: 'Move session handling to server side', description: 'Replace the remaining client-side session code with server-side sessions and an httpOnly cookie.', expect: 'related' },
  { ref: 'idempotent', summary: 'Make webhook retries safe', description: 'Retry the charge with an idempotency key so replays never double charge.', expect: 'related' },
  { ref: 'cache', summary: 'Cache the product catalogue', description: 'Add a Redis cache in front of the catalogue service to cut p95 latency.', expect: 'clear' },
  { ref: 'copy', summary: 'Update pricing page copy', description: 'New wording from marketing for the three plan tiers.', expect: 'clear' },
].map((w) => ({ ...w, adf: { type: 'doc', version: 1, content: [para(w.description)] } }));

export const DEMO_PROJECT = { key: 'PAY', name: 'Payments Platform (demo)' };
export const DEMO_SPACE = { key: 'PAYENG', name: 'Payments Engineering (demo)' };
