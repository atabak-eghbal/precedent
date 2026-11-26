// Display helpers shared by the panel and the Register.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "2026-03-03" -> "Mar 3, 2026"
export function shortDate(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return iso || '';
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

// "2026-11-25T01:56:00Z" -> "Nov 25, 01:56" in the viewer's time zone
export function shortTime(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return iso || '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hh}:${mm}`;
}

// "2026-03-03" -> "8 months ago"
export function ago(iso, now = Date.now()) {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return '';
  const days = Math.floor((now - t) / 86400000);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 45) return `${days} days ago`;
  const months = Math.round(days / 30.4);
  if (months < 18) return `${months} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

// withSource: false when the caller renders the source as a link of its own.
export const decisionMeta = (d, withSource = true) =>
  [
    d.owner ? `Owner: ${typeof d.owner === 'string' ? d.owner : d.owner.displayName || '—'}` : null,
    d.decidedAt ? `decided ${ago(d.decidedAt)} (${shortDate(d.decidedAt)})` : null,
    withSource && d.source?.title ? `source: ${d.source.title}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
