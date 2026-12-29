const { createClient } = require('@supabase/supabase-js');

const MAX_URLS = 25;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://vintageclosetpdx.com');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-import-password');
}

const { parseVinted, parseDepop, sourceInfo, cdnImage } = require('../listing-parser');

async function fetchResponse(url, type, strict = false) {
  const response = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', accept: type === 'html' ? 'text/html,application/xhtml+xml' : 'image/avif,image/webp,image/*,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9' }, redirect: strict ? 'error' : 'follow', signal: AbortSignal.timeout(type === 'html' ? 20000 : 30000) });
  if (!response.ok) { if (type === 'html' && response.status === 403) throw new Error('The marketplace refused the server request (403). Use your saved listing page or original photos in the recovery option below.'); throw new Error(`Could not download ${type} (${response.status}).`); } return response;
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
  return parseDepop(html, publicUrl);
}

function validateDraft(sourceUrl, draft) {
  const {platform,id}=sourceInfo(sourceUrl);
  const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const name = text(draft?.name, 250), price = Number(draft?.price);
  if (!name || !Number.isFinite(price) || price <= 0) throw new Error('Provide a listing title and a positive price.');
  const photos=draft?.photoFiles??[];
  if (!Array.isArray(photos) || photos.length>20 || photos.reduce((n,x)=>n+(typeof x==='string'?x.length:3000000),0)>2800000) throw new Error('Local photos are too large. Use up to 20 compressed photos.');
  for (const photo of photos) {
    if(typeof photo!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo))throw new Error('Invalid local JPEG photo.');
    const bytes=Buffer.from(photo.slice(23),'base64');
    if(bytes.length<4||bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217)throw new Error('Invalid local JPEG photo.');
  }
  const list=draft?.images??[];
  if (!Array.isArray(list)||list.length>20||(!photos.length&&!list.length)) throw new Error('Provide 1–20 photo URLs or upload your original photos.');
  const images=photos.length?[]:[...new Set(list.map(value=>{
    const url=cdnImage(value,platform);
    if(!url)throw new Error('Only HTTPS photo URLs from the correct marketplace CDN are accepted.');
    return url;
  }))];
  return { id, platform, name, price, images, photoFiles:photos, description:text(draft.description,12000), size:text(draft.size,80), condition:text(draft.condition,100), category:text(draft.category,100)||'Vintage Clothing', manual:true };
}

async function copyImages(supabase, listing) {
  const urls = [];
  const photos=listing.photoFiles?.length?listing.photoFiles:listing.images;
  for (const [index, imageUrl] of photos.entries()) {
    let bytes,type;
    if(listing.photoFiles?.length){bytes=Buffer.from(imageUrl.slice(23),'base64');type='image/jpeg';}
    else {const response = await fetchResponse(imageUrl, 'image', listing.manual === true);bytes=Buffer.from(await response.arrayBuffer());type=response.headers.get('content-type') || 'image/webp';}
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
  if (!urls.length || urls.length > MAX_URLS || urls.some(url=>{try{sourceInfo(url);return false}catch{return true}})) return res.status(400).json({ error: `Provide 1–${MAX_URLS} valid Vinted or Depop item URLs.` });
  const manual = req.body?.draft;
  if (manual && (urls.length !== 1 || mode === 'refresh')) return res.status(400).json({ error: 'A manual draft requires one listing URL.' });
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }), results = [];
  for (const url of urls) { try { const listing = manual ? validateDraft(url, manual) : sourceInfo(url).platform==='depop' ? await scrapeDepop(url) : await scrapeVinted(url); results.push(mode === 'preview' ? { success: true, sourceUrl: url, draft: listing } : mode === 'refresh' ? { success: true, sourceUrl: url, ...(await refreshMetadata(supabase, listing, url)) } : { success: true, sourceUrl: url, ...(await publish(supabase, listing, url)) }); } catch (error) { results.push({ success: false, sourceUrl: url, error: error.message }); } }
  const success = results.filter((result) => result.success).length; return res.status(success === urls.length ? 201 : 207).json({ success, failed: urls.length - success, results });
};
