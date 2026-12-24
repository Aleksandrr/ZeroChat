/**
 * Self-contained HTML viewer for the chat export archive.
 *
 * The generated index.html embeds the message log as an inline JSON
 * script (so it works from file:// with no fetch/CORS issues) and
 * references attachments via relative `media/…` paths. Dark/light is
 * driven by `prefers-color-scheme`; no external assets, no JS deps.
 *
 * All human-readable strings arrive via the `ViewerStrings` dictionary
 * (RULES.md §6.4 — no Cyrillic outside src/i18n): the export runs inside
 * the app, so the archive's viewer is localized with the exporting
 * user's language and baked in at generation time.
 */

import type { ChatExportManifest, ExportMessageView } from './export-types';

/** Localized strings baked into the generated page. */
export interface ViewerStrings {
  search: string;
  messages: string;
  attachments: string;
  skipped: string;
  edited: string;
  replyTo: string;
  missing: string;
  file: string;
  generated: string;
}

export function buildViewerHtml(
  manifest: ChatExportManifest,
  messages: ExportMessageView[],
  strings: ViewerStrings,
): string {
  const payload = JSON.stringify({ manifest, messages }).replace(/</g, '\\u003c');
  const dict = JSON.stringify(strings).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(manifest.chat.name || 'Chat export')}</title>
<style>
  :root {
    --bg: #f5f6f8; --panel: #ffffff; --text: #111418; --muted: #6b7280;
    --accent: #2563eb; --bubble-out: #dbeafe; --bubble-in: #e9eaec;
    --border: #e2e4e8;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f1115; --panel: #171a21; --text: #e6e8ec; --muted: #9aa1ad;
      --accent: #60a5fa; --bubble-out: #1e3a5f; --bubble-in: #22262f;
      --border: #2a2f3a;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
  header { position: sticky; top: 0; z-index: 2; background: var(--panel); border-bottom: 1px solid var(--border); padding: 14px 20px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  header h1 { font-size: 17px; margin: 0; flex: 1; min-width: 200px; }
  header .meta { color: var(--muted); font-size: 13px; }
  #search { padding: 7px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); min-width: 220px; }
  main { max-width: 860px; margin: 0 auto; padding: 20px 16px 60px; }
  .day { text-align: center; margin: 22px 0 10px; }
  .day span { background: var(--panel); border: 1px solid var(--border); color: var(--muted); border-radius: 999px; padding: 3px 12px; font-size: 12.5px; }
  .msg { display: flex; margin: 6px 0; }
  .msg.out { justify-content: flex-end; }
  .bubble { max-width: 72%; background: var(--bubble-in); border-radius: 14px; padding: 8px 12px; word-wrap: break-word; }
  .msg.out .bubble { background: var(--bubble-out); }
  .bubble .author { font-size: 12.5px; font-weight: 600; color: var(--accent); margin-bottom: 2px; }
  .bubble .text { white-space: pre-wrap; }
  .bubble .info { display: flex; gap: 8px; font-size: 11.5px; color: var(--muted); margin-top: 3px; align-items: center; }
  .bubble .pin { color: var(--accent); }
  .att { margin-top: 6px; display: grid; gap: 6px; }
  .att img { max-width: 100%; max-height: 340px; border-radius: 8px; display: block; }
  .att video { max-width: 100%; max-height: 340px; border-radius: 8px; display: block; }
  .att audio { width: 100%; }
  .att a.file { display: inline-flex; gap: 8px; align-items: center; background: var(--panel); border: 1px solid var(--border); padding: 8px 12px; border-radius: 8px; text-decoration: none; color: var(--text); font-size: 13.5px; }
  .att a.file:hover { border-color: var(--accent); }
  .att .missing { font-size: 12.5px; color: var(--muted); font-style: italic; }
  .quote { font-size: 12.5px; color: var(--muted); margin-bottom: 4px; border-left: 2px solid var(--border); padding-left: 8px; }
  .hidden { display: none !important; }
  footer { text-align: center; color: var(--muted); font-size: 12px; padding: 18px; }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(manifest.chat.name || 'Chat')}</h1>
  <span class="meta">${manifest.counters.messages} ${escapeHtml(strings.messages)} &#183; ${manifest.counters.mediaFiles} ${escapeHtml(strings.attachments)}${manifest.counters.skippedMedia ? ` &#183; ${manifest.counters.skippedMedia} ${escapeHtml(strings.skipped)}` : ''}</span>
  <input id="search" type="search" placeholder="${escapeHtml(strings.search)}">
</header>
<main id="log" aria-live="polite"></main>
<footer>${escapeHtml(strings.generated)} ${escapeHtml(manifest.generatedAt)} &#183; zerochat client-side export</footer>
<script id="payload" type="application/json">${payload}</script>
<script id="dict" type="application/json">${dict}</script>
<script>
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('payload').textContent);
  var L = JSON.parse(document.getElementById('dict').textContent);
  var manifest = data.manifest, messages = data.messages;
  var log = document.getElementById('log');
  var frag = document.createDocumentFragment();

  var senderNames = {};
  manifest.chat.participants.forEach(function (p) {
    senderNames[p.id] = p.displayName || p.username || p.id;
  });

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dayKey(ts) { return new Date(ts).toDateString(); }
  function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  function fmtDay(ts) { return new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' }); }

  function renderAttachment(a) {
    if (!a.path) return '<div class="missing">' + esc(L.missing) + ': ' + esc(a.fileName) + '</div>';
    var href = esc(a.path);
    if (a.type === 'image') return '<a href="' + href + '" target="_blank"><img src="' + href + '" alt="' + esc(a.fileName) + '" loading="lazy"></a>';
    if (a.type === 'video') return '<video src="' + href + '" controls preload="metadata"></video>';
    if (a.type === 'audio' || a.type === 'voice') return '<audio src="' + href + '" controls preload="metadata"></audio>';
    return '<a class="file" href="' + href + '" target="_blank">&#128196; ' + esc(a.fileName || L.file) + '</a>';
  }

  var lastDay = '';
  messages.forEach(function (m) {
    var dk = dayKey(m.timestamp);
    if (dk !== lastDay) {
      lastDay = dk;
      var day = document.createElement('div');
      day.className = 'day';
      day.innerHTML = '<span>' + esc(fmtDay(m.timestamp)) + '</span>';
      frag.appendChild(day);
    }
    var row = document.createElement('div');
    row.className = 'msg' + (m.status === 'read' || m.status === 'delivered' ? ' out' : '');
    row.dataset.text = (m.content || '').toLowerCase();
    var name = esc(senderNames[m.senderId] || m.senderName || m.senderId);
    var info = '<span>' + esc(fmtTime(m.timestamp)) + '</span>'
      + (m.isEdited ? '<span>' + esc(L.edited) + '</span>' : '')
      + (m.isPinned ? '<span class="pin">&#128204;</span>' : '');
    var atts = (m.attachments && m.attachments.length)
      ? '<div class="att">' + m.attachments.map(renderAttachment).join('') + '</div>'
      : '';
    var quote = m.replyTo ? '<div class="quote">' + esc(L.replyTo) + ' ' + esc(m.replyTo) + '</div>' : '';
    row.innerHTML = '<div class="bubble"><div class="author">' + name + '</div>'
      + quote
      + (m.content ? '<div class="text">' + esc(m.content) + '</div>' : '')
      + atts
      + '<div class="info">' + info + '</div></div>';
    frag.appendChild(row);
  });
  log.appendChild(frag);

  document.getElementById('search').addEventListener('input', function (e) {
    var q = e.target.value.trim().toLowerCase();
    var rows = log.querySelectorAll('.msg');
    rows.forEach(function (row) {
      row.classList.toggle('hidden', q !== '' && row.dataset.text.indexOf(q) === -1);
    });
  });
})();
</script>
</body>
</html>`;
}

// ==================== Helpers ====================

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string
  ));
}
