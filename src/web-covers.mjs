// Pure local cover presentation and opt-in public image extraction.
const palettes = [
  ['#e9e4f4','#51456f'], ['#e1ece6','#426456'], ['#f3e6d6','#805b37'],
  ['#e1ebf6','#375b86'], ['#f2e3e6','#854b60'], ['#e7e8eb','#495567']
];
export function coverTheme(url) {
  const domain = new URL(url).hostname.replace(/^www\./i, '');
  let hash = 0;
  for (const ch of domain) hash = (Math.imul(hash, 31) + ch.codePointAt(0)) >>> 0;
  const [background, foreground] = palettes[hash % palettes.length];
  return {domain, background, foreground, initial: Array.from(domain)[0]?.toUpperCase() || 'W'};
}
export function renderWebFallback(book, target) {
  const {domain, background, foreground, initial} = coverTheme(book.url);
  const doc = target.ownerDocument;
  const art = doc.createElement('span');
  art.className = 'web-cover-art';
  art.style.setProperty('--cover-bg', background);
  art.style.setProperty('--cover-fg', foreground);
  for (const [name, value] of [['mark',initial], ['headline',book.title || domain], ['domain',domain]]) {
    const el = doc.createElement('span');
    el.className = 'web-cover-' + name;
    el.textContent = value;
    art.append(el);
  }
  target.replaceChildren(art);
}

function safeUrl(raw, base) {
  try {
    const url = new URL(raw, base);
    if (!raw || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}
export function extractCoverCandidates(html, base, doc = document) {
  // Template contents are inert: do not execute HTML or load embedded resources.
  const template = doc.createElement('template');
  template.innerHTML = html;
  const root = template.content;
  const collect = values => [...new Set(values.map(raw => safeUrl(raw, base)).filter(Boolean))].slice(0, 6);
  const images = [];
  for (const selector of ['meta[property="og:image"]','meta[property="og:image:secure_url"]','meta[name="twitter:image"]','meta[property="twitter:image"]']) {
    for (const node of root.querySelectorAll(selector)) images.push(node.getAttribute('content'));
  }
  for (const node of root.querySelectorAll('article img, main img, [role="main"] img')) {
    if (node.closest('nav,aside,footer,header') || ['width','height'].some(a => node.hasAttribute(a) && Number(node.getAttribute(a)) > 0 && Number(node.getAttribute(a)) < 100)) continue;
    images.push(node.getAttribute('data-src') || node.getAttribute('src'));
  }
  const icons = [...root.querySelectorAll('link[rel~="icon"],link[rel="apple-touch-icon"]')].map(el => el.getAttribute('href'));
  if (!icons.length) icons.push(new URL('/favicon.ico', base).href);
  return {images:collect(images), icons:collect(icons)};
}
async function boundedFetch(url, limit, signal) {
  // No cookies, no redirects to unapproved sites, no third-party cover service.
  const res = await fetch(url, {credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal});
  if (!res.ok || Number(res.headers.get('content-length')) > limit || !res.body) throw new Error('Unavailable cover source');
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Cover source too large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return new Blob(chunks, {type:res.headers.get('content-type') || ''});
}
async function getBitmap(url, signal, isIcon) {
  const blob = await boundedFetch(url, 4 * 1024 * 1024, signal);
  if (!/^image\/(?:png|jpeg|webp|gif|avif|x-icon|vnd.microsoft.icon)(?:;|$)/i.test(blob.type)) return null;
  const bitmap = await createImageBitmap(blob);
  if ((!isIcon && (bitmap.width < 240 || bitmap.height < 140)) || bitmap.width * bitmap.height > 16000000) {
    bitmap.close(); return null;
  }
  return bitmap;
}
function wrap(ctx, title, width, maxLines) {
  const text = title.trim().replace(/\s+/g,' ');
  const segments = Array.from(new Intl.Segmenter(undefined, {granularity:'word'}).segment(text), item => item.segment);
  // Keep words intact where possible, split exceptionally long words only.
  const chars = segments.flatMap(segment => ctx.measureText(segment).width > width ? Array.from(segment) : [segment]);
  const lines = [];
  let line = '';
  for (const ch of chars) {
    if (ctx.measureText(line + ch).width > width && line) {
      lines.push(line.trim()); line = '';
      if (lines.length === maxLines) {
        let last = lines.pop();
        while (last && ctx.measureText(last + '…').width > width) last = last.slice(0,-1);
        lines.push(last + '…'); return lines;
      }
    }
    line += line ? ch : ch.trimStart();
  }
  if (line) lines.push(line.trim());
  return lines;
}
export async function generateWebCover(book,{signal:external}={}) {
  const timeout=AbortSignal.timeout(12000);
  const signal=external?AbortSignal.any([timeout,external]):timeout;
  let candidates;
  try {
    const html = await boundedFetch(book.url, 2 * 1024 * 1024, signal);
    if (!/^(text\/html|application\/xhtml\+xml)/i.test(html.type)) return null;
    candidates = extractCoverCandidates(await html.text(), book.url);
  } catch { return null; }
  let bitmap, hero = false;
  // Cross-origin images must be publicly CORS-readable or already authorized by the browser.
  for (const [items, isIcon] of [[candidates.images,false],[candidates.icons,true]]) {
    for (const url of items) {
      if (signal.aborted) break;
      try { bitmap = await getBitmap(url, signal, isIcon); } catch { /* next candidate */ }
      if (bitmap) { hero = !isIcon; break; }
    }
    if (bitmap) break;
  }
  if (!bitmap) return null;
  try {
    const {domain, background, foreground} = coverTheme(book.url);
    const canvas = document.createElement('canvas');
    canvas.width = 252; canvas.height = 340;
    const ctx = canvas.getContext('2d', {alpha:false});
    ctx.fillStyle = background; ctx.fillRect(0,0,252,340);
    ctx.strokeStyle = foreground; ctx.globalAlpha = .13;
    for (const r of [76,100]) { ctx.beginPath(); ctx.arc(252,20,r,0,Math.PI*2); ctx.stroke(); }
    ctx.globalAlpha = 1;
    if (hero) {
      const w=224,h=188,scale=Math.max(w/bitmap.width,h/bitmap.height);
      ctx.save(); ctx.beginPath(); ctx.roundRect(14,14,w,h,6); ctx.clip();
      ctx.drawImage(bitmap,14+(w-bitmap.width*scale)/2,14+(h-bitmap.height*scale)/2,bitmap.width*scale,bitmap.height*scale); ctx.restore();
    } else {
      const scale=Math.min(50/bitmap.width,50/bitmap.height);
      ctx.drawImage(bitmap,24,24,bitmap.width*scale,bitmap.height*scale);
    }
    ctx.fillStyle = foreground; ctx.font = 'bold 24px system-ui,sans-serif';
    wrap(ctx,book.title || domain,204,hero ? 3 : 5).forEach((line,i)=>ctx.fillText(line,24,(hero?236:128)+i*25));
    ctx.globalAlpha=.28;ctx.fillRect(24,304,204,1);ctx.globalAlpha=1;
    ctx.font='15px system-ui,sans-serif';ctx.fillText(domain,24,325,204);
    return await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.82));
  } finally { bitmap.close(); }
}
