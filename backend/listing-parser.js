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

if (typeof module !== 'undefined') module.exports = { parseVinted, listingId, meta, decodeHtml };
