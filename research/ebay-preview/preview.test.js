'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {ebayUrl,parseSellerItem,readSellerListing} = require('./preview');
const id='920251334846';
const url='https://www.ebay.com/itm/920251334846?itmmeta=01MB0HM9ZDRQSN7SWA40RN673X&hash=itemd6434100be:g:xPkAAeSwrOZrHv78';
// All item fields below are invented test data, NOT retrieved from the listing.
const xml=`<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><Item>
<ItemID>${id}</ItemID><Seller><UserID>fixture-seller</UserID></Seller><ListingType>FixedPriceItem</ListingType><Quantity>1</Quantity>
<Title>Fixture &amp; Test</Title><Description><![CDATA[<p>Fixture description</p><p>Measurements only for test</p>]]></Description>
<SellingStatus><ListingStatus>Active</ListingStatus><QuantitySold>0</QuantitySold><CurrentPrice currencyID="USD">123.45</CurrentPrice></SellingStatus>
<ConditionDisplayName>Pre-owned</ConditionDisplayName><PrimaryCategory><CategoryName>Clothing</CategoryName></PrimaryCategory>
<ItemSpecifics><NameValueList><Name>Size</Name><Value>M</Value></NameValueList></ItemSpecifics>
<PictureDetails><PictureURL>https://i.ebayimg.com/images/g/TEST/s-l1600.jpg</PictureURL><PictureURL>https://i.ebayimg.com/images/g/TEST2/s-l1600.jpg</PictureURL></PictureDetails>
</Item></GetItemResponse>`;
test('real supplied URL extracts stable ID and strips tracking parameters',()=>assert.deepEqual(ebayUrl(url),{id,sourceUrl:'https://www.ebay.com/itm/'+id}));
test('rejects deceptive host and bad item path',()=>{assert.throws(()=>ebayUrl('https://ebay.com.evil.test/itm/'+id));assert.throws(()=>ebayUrl('https://www.ebay.com/sch/'+id));});
test('complete fixture fields including pictures, HTML description and size',()=>{const d=parseSellerItem(xml,id,'fixture-seller'); assert.equal(d.name,'Fixture & Test'); assert.match(d.description,/Measurements only for test/); assert.equal(d.price,123.45); assert.equal(d.size,'M');assert.equal(d.condition,'Pre-owned');assert.equal(d.images.length,2);});
test('rejects mismatched seller or item',()=>{assert.throws(()=>parseSellerItem(xml,id,'other'));assert.throws(()=>parseSellerItem(xml,'123456789012','fixture-seller'));});
test('rejects sold, non-USD, incomplete, variation and external photos',()=>{for(const variant of [xml.replace('Active','Completed'),xml.replace('USD','GBP'),xml.replace('<Name>Size</Name>','<Name>Brand</Name>'),xml.replace('<ItemID>','<Variations/><ItemID>'),xml.replace('i.ebayimg.com','evil.test')])assert.throws(()=>parseSellerItem(variant,id,'fixture-seller'));});
test('rejects XML entity definitions',()=>assert.throws(()=>parseSellerItem('<!DOCTYPE x [<!ENTITY z "test">]>'+xml,id,'fixture-seller')));
test('without approved use never sends a request',async()=>{let calls=0;await assert.rejects(readSellerListing(url,{},async()=>{calls++;}));assert.equal(calls,0);});
test('authorized request shape with mock fetch only',async()=>{const r=await readSellerListing(url,{approvedSellerDataUse:true,token:'fixture-only',sellerName:'fixture-seller',apiVersion:'9999'},async(endpoint,opts)=>{assert.equal(endpoint,'https://api.ebay.com/ws/api.dll');assert.equal(opts.headers['X-EBAY-API-CALL-NAME'],'GetItem');assert.match(opts.body,new RegExp(id));return {ok:true,text:async()=>xml};});assert.equal(r.draft.id,id);});
