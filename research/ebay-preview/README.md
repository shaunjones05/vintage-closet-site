# eBay seller-data preview experiment

Not part of the live dashboard. This prototype implements a read-only Trading API GetItem adapter to map the authenticated seller's active fixed-price listing into the existing storefront draft fields. It does not publish, save photos or modify any marketplace or storefront inventory.

Run `npm ci` and `npm test`. The supplied eBay URL is tested for ID extraction only; the other response fields are synthetic fixtures. No marketplace API was called.

Before connecting: obtain eBay developer approval for this specific use of seller-authored data on the independent storefront, a supported Trading API version, and authorized seller OAuth credentials. Keep tokens server-side; configure refresh securely and never paste them into chat or commit them. Confirm the exact seller username and production item ID. Test against a real listing using read-only preview before adding a dashboard route. Confirm rights to copy the seller's photos, exact size, condition, description formatting, currency, and available stock. Unsupported variant, missing-size, or externally hosted photo responses deliberately fail closed in this experiment.

References:
- https://developer.ebay.com/devzone/xml/docs/Reference/eBay/GetItem.html
- https://developer.ebay.com/devzone/xml/docs/Concepts/MakingACall.html

For Depop and Vinted, use authorized partner access or an approved read-only feed from the seller's crosslisting system. Keep the existing paste-link interface; resolve marketplace listing IDs to catalog records. Do not use blocked HTML access as the long-term data source.
