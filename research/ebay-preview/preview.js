'use strict';

// Standalone, read-only experiment; intentionally not wired into production.
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { convert } = require('html-to-text');
const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: true, processEntities: true });
const array = value => value == null ? [] : Array.isArray(value) ? value : [value];
const str = value => typeof value === 'string' ? value.trim() : '';

function ebayUrl(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !['www.ebay.com','ebay.com'].includes(u.hostname)) throw new Error('Use a US eBay item link.');
  const match = u.pathname.match(/^\/itm\/(?:[^/]+\/)?([0-9]{9,15})\/?$/);
  if (!match) throw new Error('The eBay link does not contain a valid item ID.');
  return { id: match[1], sourceUrl: 'https://www.ebay.com/itm/' + match[1] };
}
function parseSellerItem(xml, expectedId, sellerName) {
  if (!sellerName || !/^[0-9]{9,15}$/.test(expectedId)) throw new Error('Missing seller identity or listing ID.');
  if (typeof xml !== 'string' || xml.length > 5000000 || /<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('Invalid eBay response.');
  const root = parser.parse(xml).GetItemResponse;
  if (!root || !['Success','Warning'].includes(root.Ack)) throw new Error('eBay did not return an authorized item.');
  if (array(root.Errors).some(e => e.SeverityCode === 'Error')) throw new Error('eBay returned an item error.');
  const item = root.Item;
  if (!item || item.ItemID !== expectedId || str(item.Seller?.UserID).toLowerCase() !== sellerName.toLowerCase()) throw new Error('Listing does not match the connected seller and item.');
  if (item.SellingStatus?.ListingStatus !== 'Active' || !['FixedPriceItem','StoresFixedPrice'].includes(item.ListingType)) throw new Error('Listing is not an active fixed-price item.');
  if (Object.hasOwn(item,'Variations')) throw new Error('Variant listings require a separate mapping.');
  const status = item.SellingStatus, quantity = Number(item.Quantity), sold = Number(status.QuantitySold);
  if (!Number.isInteger(quantity) || !Number.isInteger(sold) || quantity <= sold || sold < 0) throw new Error('No confirmed available stock.');
  const price = Number(status.CurrentPrice?.['#text']);
  if (status.CurrentPrice?.['@_currencyID'] !== 'USD' || !Number.isFinite(price) || price <= 0) throw new Error('Missing a valid USD listing price.');
  const images = [...new Set(array(item.PictureDetails?.PictureURL).map(str))];
  if (!images.length || images.length > 24 || images.some(v => {
    try { const u = new URL(v); return u.protocol !== 'https:' || u.username || u.password || u.port || u.hostname !== 'i.ebayimg.com'; } catch { return true; }
  })) throw new Error('Missing or unsupported eBay-hosted listing images.');
  const specifics = array(item.ItemSpecifics?.NameValueList);
  const size = specifics.filter(v => str(v.Name).toLowerCase() === 'size').flatMap(v => array(v.Value)).map(str).filter(Boolean).join(', ');
  const name = str(item.Title);
  const description = convert(str(item.Description), { wordwrap: false, selectors: [{selector:'img',format:'skip'},{selector:'a',options:{ignoreHref:true}}] }).trim();
  const condition = str(item.ConditionDisplayName);
  if (!name || !description || !size || !condition) throw new Error('Required title, description, size, or condition missing; do not guess.');
  return { platform:'ebay', id:expectedId, name, description, price, size, condition, category:str(item.PrimaryCategory?.CategoryName), images };
}
async function readSellerListing(url, config, request = fetch) {
  const {id,sourceUrl} = ebayUrl(url);
  // Enable only after eBay approves this intended seller-data use.
  if (config?.approvedSellerDataUse !== true) throw new Error('Seller data use must be approved before making a live eBay request.');
  if (!config.token || !config.sellerName || !/^\d{4}$/.test(config.apiVersion || '')) throw new Error('Missing authorized eBay seller credentials and supported API version.');
  const result = await request('https://api.ebay.com/ws/api.dll', {
    method:'POST', redirect:'error', signal: AbortSignal.timeout(15000),
    headers:{ 'Content-Type':'text/xml','X-EBAY-API-CALL-NAME':'GetItem','X-EBAY-API-SITEID':'0','X-EBAY-API-COMPATIBILITY-LEVEL':config.apiVersion,'X-EBAY-API-IAF-TOKEN':config.token },
    body:'<?xml version="1.0" encoding="UTF-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'+id+'</ItemID><DetailLevel>ReturnAll</DetailLevel><IncludeItemSpecifics>true</IncludeItemSpecifics></GetItemRequest>'
  });
  if (!result.ok) throw new Error('eBay API request failed (HTTP '+result.status+').');
  return { sourceUrl, draft:parseSellerItem(await result.text(),id,config.sellerName) };
}
module.exports = {ebayUrl,parseSellerItem,readSellerListing};
