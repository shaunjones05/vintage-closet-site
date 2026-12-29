function decodeHtml(value = '') {
  return value.replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/<[^>]*>/g, '').trim();
}

function meta(html, property) {
  const escaped = property.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  for (const pattern of [new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, 'i'), new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, 'i')]) {
    const found = html.match(pattern); if (found) return decodeHtml(found[1]);
  }
  return '';
}

function listingId(url) { const found = url.match(/\/items\/(\d+)/); if (!found) throw new Error('Vinted URL must include an item ID.'); return found[1]; }
function extractImages(html) { return [...new Set([...html.matchAll(/https:\\?\/\\?\/images\d+\.vinted\.net[^"'\\\s<]+?\/f800\/[^"'\\\s<]+/g)].map((m) => m[0].replace(/\\u0026/g, '&').replace(/\\\//g, '/')))]; }
function parseTextValue(html, testId, itemProp) {
  // Vinted renders the label ("Size" / "Condition") before the actual value.
  // Target the value container, and normalize escaped Next.js payload markup too.
  const page = html.replace(/\\\\"/g, '"').replace(/\\u003c/g, '<').replace(/\\u003e/g, '>').replace(/\\u0026/g, '&');
  const escapedTestId = testId.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const escapedItemProp = itemProp.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const patterns = [
    new RegExp(`data-testid=["']${escapedTestId}["'][\\s\\S]{0,2500}?itemProp=["']${escapedItemProp}["'][^>]*>[\\s\\S]{0,600}?<span[^>]*>([^<]+)`, 'i'),
    new RegExp(`data-testid=["']${escapedTestId}["'][\\s\\S]{0,2500}?web_ui__Text__bold[^>]*>([^<]+)`, 'i')
  ];
  for (const pattern of patterns) { const found = page.match(pattern); if (found) return decodeHtml(found[1]); }
  return '';
}

function parseVinted(html, sourceUrl, partial = false) {
  const id = listingId(sourceUrl), name = meta(html, 'og:title').replace(/\s*\|\s*Vinted\s*$/i, ''), description = meta(html, 'og:description');
  // Vinted currently serializes its page data with escaped JSON characters.
  // Support both its normal JSON and escaped React payload variants.
  const priceMatch = html.match(/"originalAskingAmount":\{"amount":"([\d.]+)"/) || html.match(/\\\"originalAskingAmount\\\":\{\\\"amount\\\":\\\"([\d.]+)\\\"/);
  const price = Number(priceMatch?.[1] || meta(html, 'product:price:amount')), images = extractImages(html);
  if (!partial && (!name || !Number.isFinite(price) || price <= 0 || !images.length)) throw new Error('Vinted did not return the required title, price, or photos.');
  return { id, name, description, price, images, size: parseTextValue(html, 'item-attributes-size', 'size'), condition: parseTextValue(html, 'item-attributes-status', 'status'), category: 'Jackets', platform: 'vinted' };
}

function sourceInfo(sourceUrl) {
  const u = new URL(sourceUrl);
  if (u.protocol !== 'https:' || u.username || u.password || u.port) throw new Error('Use an HTTPS listing link.');
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'vinted.com' && /^\/items\/\d+(?:[-/]|$)/.test(u.pathname)) return { platform: 'vinted', id: listingId(u.pathname) };
  const match = u.pathname.match(/^\/products\/([a-z0-9_-]+)(?:\/manage)?\/?$/i);
  if (host === 'depop.com' && match) return { platform: 'depop', id: match[1].toLowerCase() };
  throw new Error('Use a Vinted or Depop product link.');
}
function canonicalUrl(html) {
  return meta(html, 'og:url') || html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i)?.[1] || '';
}
function cdnImage(value, platform) {
  if (typeof value !== 'string') return '';
  try {
    const u = new URL(value.replace(/&amp;/g, '&').replace(/\\u0026/g,'&').replace(/\\\//g,'/'));
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    const valid = platform === 'vinted' ? /^images\d*\.vinted\.net$/i.test(u.hostname) : u.hostname === 'media-photos.depop.com';
    return valid ? u.href : '';
  } catch { return ''; }
}
function parseDepop(html, sourceUrl, partial = false) {
  const id = sourceInfo(sourceUrl).id;
  const candidates = [];
  const collect = node => { if (Array.isArray(node)) node.forEach(collect); else if (node && typeof node === 'object') { if ([node['@type']].flat().includes('Product')) candidates.push(node); if (node['@graph']) collect(node['@graph']); }};
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) { try { collect(JSON.parse(m[1])); } catch {} }
  const product = candidates.find(p=>p.url && (()=>{try{return sourceInfo(p.url).id===id}catch{return false}})()) || (candidates.length===1 && !candidates[0].url ? candidates[0] : {});
  const offers = Array.isArray(product.offers) ? product.offers[0] : product.offers;
  const name = decodeHtml(String(product.name || meta(html,'og:title'))).replace(/\s*\|\s*Depop\s*$/i,'');
  const description = decodeHtml(String(product.description || meta(html,'og:description')));
  const price = Number(String(offers?.price || meta(html,'product:price:amount') || meta(html,'og:price:amount') || '').replace(/,/g,''));
  const structured = [product.image].flat().map(x=>typeof x==='string'?x:x?.url||x?.contentUrl);
  const og = meta(html,'og:image');
  const images = [...new Set([...structured,og].map(x=>cdnImage(x,'depop')).filter(Boolean))];
  // Do not take unrelated recommendation photos from the rest of the page.
  if (!partial && (!name || !Number.isFinite(price) || price <= 0 || !images.length)) throw new Error('Depop did not return the required title, price, or listing photos. Recover the listing below.');
  return { id, name, description, price, images, size: typeof product.size==='string'?product.size:'', condition: typeof product.itemCondition==='string'?product.itemCondition.split('/').pop().replace(/Condition$/,''):'', category:'Vintage Clothing', platform:'depop' };
}

if (typeof module !== 'undefined') module.exports = { parseVinted, parseDepop, listingId, meta, decodeHtml, sourceInfo, canonicalUrl, cdnImage };
