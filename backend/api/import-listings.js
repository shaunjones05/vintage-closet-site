const { createClient } = require('@supabase/supabase-js');

const MAX_URLS = 25;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://vintageclosetpdx.com');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-import-password');
}

const { parseVinted, listingId, meta } = require('../listing-parser');

async function fetchResponse(url, type, strict = false) {
  const response = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', accept: type === 'html' ? 'text/html,application/xhtml+xml' : 'image/avif,image/webp,image/*,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9' }, redirect: strict ? 'error' : 'follow', signal: AbortSignal.timeout(type === 'html' ? 20000 : 30000) });
  if (!response.ok) { if (type === 'html' && response.status === 403) throw new Error('The marketplace refused the server request (403). For Vinted, open your own listing and use the saved-page or manual draft option below.'); throw new Error(`Could not download ${type} (${response.status}).`); } return response;
}

async function scrapeVinted(sourceUrl) {
  const html = await (await fetchResponse(sourceUrl, 'html')).text();
  return parseVinted(html, sourceUrl);
}

async function scrapeDepop(sourceUrl) {
  // Seller dashboard links end in /manage/. They require a Depop login and
  // return 403 from Vercel, while the matching public product URL is usable.
  const publicUrl = sourceUrl.replace(/\/manage\/?(?=[?#]|$)/i, '/');
  const html = await (await fetchResponse(publicUrl, 'html')).text();
  const id = publicUrl.match(/products\/[^/?#]+/i)?.[0].replace(/^products\//i, '') || `depop-${Buffer.from(publicUrl).toString('base64url').slice(0, 20)}`;
  const name = meta(html, 'og:title').replace(/\s*\|\s*Depop\s*$/i, '');
  const description = meta(html, 'og:description');
  const price = Number((meta(html, 'product:price:amount') || html.match(/\$\s*([\d,.]+)/)?.[1] || '').replace(/,/g, ''));
  const images = [...new Set([...html.matchAll(/https?:\/\/media-photos\.depop\.com\/[^"'\\s<]+/g)].map((m) => m[0]))];
  if (!name || !Number.isFinite(price) || price <= 0 || !images.length) throw new Error('Depop did not return the required title, price, or photos.');
  return { id, name, description, price, images, size: '', condition: '', category: 'Vintage Clothing', platform: 'depop' };
}

function validateVintedDraft(sourceUrl, draft) {
  const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const name = text(draft?.name, 250), price = Number(draft?.price);
  if (!name || !Number.isFinite(price) || price <= 0) throw new Error('Provide a listing title and a positive price.');
  if (!Array.isArray(draft?.images) || !draft.images.length || draft.images.length > 20) throw new Error('Provide 1–20 Vinted photo URLs.');
  const images = [...new Set(draft.images.map(value => {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !/^images\d*\.vinted\.net$/i.test(url.hostname) || url.port || url.username || url.password) throw new Error('Only HTTPS Vinted image CDN URLs are accepted.');
    return url.href;
  }))];
  return { id: listingId(sourceUrl), platform: 'vinted', name, price, images, description: text(draft.description, 12000), size: text(draft.size, 80), condition: text(draft.condition, 100), category: text(draft.category, 100) || 'Vintage Clothing', manual: true };
}

async function copyImages(supabase, listing) {
  const urls = [];
  for (const [index, imageUrl] of listing.images.entries()) {
    const response = await fetchResponse(imageUrl, 'image', listing.manual === true), bytes = Buffer.from(await response.arrayBuffer()), type = response.headers.get('content-type') || 'image/webp';
    if (!/^image\/(jpeg|png|webp|avif)(?:;|$)/i.test(type)) throw new Error('Photo '+(index+1)+' did not return a supported image.');
    const ext = type.includes('avif') ? 'avif' : type.includes('png') ? 'png' : type.includes('jpeg') ? 'jpg' : 'webp', path = `${listing.platform || 'vinted'}/${listing.id}/${String(index + 1).padStart(2, '0')}.${ext}`;
    const { error } = await supabase.storage.from('product-images').upload(path, bytes, { contentType: type, upsert: true, cacheControl: '31536000' });
    if (error) throw new Error(`Storage upload failed for photo ${index + 1}: ${error.message}`);
    urls.push(supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl);
  }
  return urls;
}

async function publish(supabase, listing, sourceUrl) {
  const code = `${listing.platform === 'depop' ? 'DPP' : 'VTD'}-${listing.id}`, images = await copyImages(supabase, listing);
  const product = { code, name: listing.name, price: listing.price, size: listing.size || null, condition: listing.condition || null, category: listing.category, description: listing.description || null, images, source_url: sourceUrl, source_platform: listing.platform || 'vinted', status: 'published', published_at: new Date().toISOString() };
  const { data: saved, error: productError } = await supabase.from('products').upsert(product, { onConflict: 'source_url' }).select().single();
  if (productError) throw new Error(`Product publish failed: ${productError.message}`);
  const { error: inventoryError } = await supabase.from('inventory').upsert({ item_code: code, status: 'available', sold_at: null, stripe_session_id: null }, { onConflict: 'item_code' });
  if (inventoryError) throw new Error(`Inventory update failed: ${inventoryError.message}`);
  return { product: saved, imageCount: images.length, code };
}

async function refreshMetadata(supabase, listing, sourceUrl) {
  if (!listing.size && !listing.condition) throw new Error('The source listing did not return a size or condition to refresh.');
  const { data, error } = await supabase.from('products')
    .update({ size: listing.size || null, condition: listing.condition || null })
    .eq('source_url', sourceUrl)
    .eq('status', 'published')
    .select('code,name,size,condition')
    .maybeSingle();
  if (error) throw new Error(`Metadata refresh failed: ${error.message}`);
  if (!data) throw new Error('No published product matches this source URL.');
  return { product: data, code: data.code, refreshed: true };
}

module.exports = async (req, res) => {
  setCors(res); if (req.method === 'OPTIONS') return res.status(204).end(); if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!process.env.IMPORT_PASSWORD || req.headers['x-import-password'] !== process.env.IMPORT_PASSWORD) return res.status(401).json({ error: 'Invalid importer password.' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return res.status(500).json({ error: 'Supabase is not configured on this Vercel project.' });
  if (!Array.isArray(req.body?.urls)) return res.status(400).json({ error: 'Provide listing URLs.' });
  const urls = [...new Set(req.body.urls.map((url) => String(url).trim()).filter(Boolean))];
  const mode = req.body?.mode === 'preview' ? 'preview' : req.body?.mode === 'refresh' ? 'refresh' : 'publish';
  if (!urls.length || urls.length > MAX_URLS || urls.some((url) => !/^https:\/\/(www\.)?(vinted\.com\/items\/\d+|depop\.com\/products\/)/i.test(url))) return res.status(400).json({ error: `Provide 1–${MAX_URLS} valid Vinted or Depop item URLs.` });
  const manual = req.body?.draft;
  if (manual && (urls.length !== 1 || mode === 'refresh' || !/^https:\/\/(www\.)?vinted\.com\/items\/\d+/i.test(urls[0]))) return res.status(400).json({ error: 'A manual draft requires one Vinted listing URL.' });
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }), results = [];
  for (const url of urls) { try { const listing = manual ? validateVintedDraft(url, manual) : /depop\.com/i.test(url) ? await scrapeDepop(url) : await scrapeVinted(url); results.push(mode === 'preview' ? { success: true, sourceUrl: url, draft: listing } : mode === 'refresh' ? { success: true, sourceUrl: url, ...(await refreshMetadata(supabase, listing, url)) } : { success: true, sourceUrl: url, ...(await publish(supabase, listing, url)) }); } catch (error) { results.push({ success: false, sourceUrl: url, error: error.message }); } }
  const success = results.filter((result) => result.success).length; return res.status(success === urls.length ? 201 : 207).json({ success, failed: urls.length - success, results });
};
