/** Keep autonomous advertising/affiliate SDKs off credential-bearing contexts.
 * Self-contained so static producers embed exactly the same initial capture
 * and permit later initialization only after the exposed context is clean.
 * The canonical sanitizer is supplied by each caller, without changing it.
 * @param {(properties: Record<string, any>) => Record<string, any>} sanitize
 * @param {Window & { __FT_SENSITIVE_DOCUMENT__?: boolean }} win
 * @param {{ referrer?: string, querySelectorAll?: Document['querySelectorAll'], documentElement?: Element } | undefined} doc
 * @param {boolean} [attempted]
 * @param {() => void} [retry] Re-enter a static producer after cleanup/SPA changes.
 * @returns {boolean}
 */
export function isSensitiveThirdPartyDocument(sanitize, win, doc, attempted = false, retry) {
 if (!win) return false;
 const deny = () => {
  win.__FT_SENSITIVE_DOCUMENT__ = true;
  try {
   if (retry && doc?.documentElement && typeof win.MutationObserver === 'function') {
   const changed = () => {
    if (isSensitiveThirdPartyDocument(sanitize, win, doc)) return;
    observer.disconnect();
    win.removeEventListener('popstate', changed);
    retry();
   };
   const observer = new win.MutationObserver(changed);
   observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
   win.addEventListener('popstate', changed);
   }
  } catch { /* An unreadable DOM stays denied; a later SPA mount can retry. */ }
  return true;
 };
 if (attempted) win.__FT_SENSITIVE_DOCUMENT__ = true;
 try {
  const context = { page_location: win.location.href, page_referrer: doc?.referrer || '' };
  const safe = sanitize(context);
  if (context.page_location === safe.page_location && context.page_referrer === safe.page_referrer) {
   // URL cleanup alone cannot authorize loading: an old iframe/src or JSON-LD
   // URL can still expose the signed URL. Inspect live, decoded URL fields without
   // rewriting it, and retain the initial-origin fact for every later retry.
   if (typeof doc?.querySelectorAll !== 'function') return deny();
   // This runs on every DOM change, over every element. Two shortcuts keep the
   // same verdict: a path of this site without query, fragment, escape or
   // userinfo is what the sanitizer returns as it is...
   const plainPath = /^(?:https:\/\/(?:cdn\.)?frontaliereticino\.ch)?\/(?!\/)[\w./-]*$/;
   /** @param {string} value */
   const unchanged = (value) => plainPath.test(value) || sanitize({ page_location: value }).page_location === value;
   const isSrcset = /^(?:srcset|imagesrcset)$/i;
   // Attribute semantics identify URL inputs. CSS, JavaScript and ordinary
   // prose can contain #/?/% syntax but are not whole URL references.
   const isUrl = /^(?:href|src|action|formaction|poster|data|cite|background|longdesc|manifest|xlink:href)$/i;
   const endsWithUrl = /(?:^|[-_:])(?:url|href|src)$/i;
   // ...and only an element with a URL attribute pays for its attribute nodes.
   /** @type {Record<string, boolean>} */
   const carriers = Object.create(null);
   /** @param {string} name */
   const carriesUrl = (name) => carriers[name] ?? (carriers[name] = isSrcset.test(name) || isUrl.test(name) || endsWithUrl.test(name));
   /** @param {any} value @param {string} [key] @returns {boolean} */
   const structuredUrlsClean = (value, key = '') => {
    if (Array.isArray(value)) return value.every((entry) => structuredUrlsClean(entry, key));
    if (value && typeof value === 'object') return Object.entries(value).every(([name, entry]) => structuredUrlsClean(entry, name));
    if (typeof value !== 'string') return true;
    const urlField = /^(?:@id|sameAs|image|logo|mainEntityOfPage|isBasedOn|license|target|item|hasMap)$/i.test(key) || /(?:url|uri|href|src)$/i.test(key);
    return !(urlField || /^(?:https?:|\/\/)[^\s]*$/i.test(value)) || unchanged(value);
   };
   /** @param {string} value */
   const srcsetUrlsClean = (value) => {
    // Extract only srcset URL tokens: commas inside a data URL are not list
    // separators; descriptors end at an unparenthesized comma (HTML whitespace).
    // WHATWG parse-a-srcset-attribute: a comma inside this URL token is not
    // another candidate; descriptor-less candidates require intervening space.
    const space = /[\t\n\f\r ]/;
    let at = 0;
    while (at < value.length) {
     while (at < value.length && (space.test(value[at]) || value[at] === ',')) at++;
     const start = at;
     while (at < value.length && !space.test(value[at])) at++;
     const token = value.slice(start, at);
     if (!token) break;
     const url = token.replace(/,+$/, '');
     if (!unchanged(url)) return false;
     // Privacy attestation also checks serialized absolute references inside
     // a non-data URL token; this does not change HTML candidate tokenization.
     if (url.includes(',') && !/^data:/i.test(url) && !url.split(/,(?=(?:https?:|[\\/]{2}))/i).every(unchanged)) return false;
     if (token.endsWith(',')) continue;
     let parentheses = 0;
     while (at < value.length) {
      const char = value[at++];
      if (char === '(') parentheses++;
      else if (char === ')' && parentheses) parentheses--;
      else if (char === ',' && !parentheses) break;
     }
    }
    return true;
   };
   /** @param {string} value */
   const refreshTarget = (value) => {
    // WHATWG shared declarative refresh steps: decimal timer, optional
    // separator, optional URL= prefix, then an optionally quoted URL target.
    const match = value.match(/^[\t\n\f\r ]*(?:[0-9][0-9.]*|\.[0-9.]*)(?:([;,][\t\n\f\r ]*|[\t\n\f\r ]+[;,]?[\t\n\f\r ]*)([\s\S]*))?$/);
    if (!match) return ''; // No refresh URL is parsed from an invalid timer.
    let target = (match[2] || '').replace(/^url[\t\n\f\r ]*=[\t\n\f\r ]*/i, '');
    const quote = target[0];
    if (quote === "'" || quote === '"') {
     const end = target.indexOf(quote, 1);
     target = target.slice(1, end < 0 ? undefined : end);
    }
    return target;
   };
   for (const element of doc.querySelectorAll('*')) {
    const meta = element.tagName === 'META';
    if (meta || element.getAttributeNames().some(carriesUrl)) for (const attribute of element.attributes) {
     if (isSrcset.test(attribute.name) && !srcsetUrlsClean(attribute.value)) return deny();
     if (meta && attribute.name.toLowerCase() === 'content') {
      const key = (element.getAttribute('property') || element.getAttribute('name') || element.getAttribute('itemprop') || '').split(':').pop();
      if (!structuredUrlsClean(attribute.value, key)) return deny();
      if ((element.getAttribute('http-equiv') || '').toLowerCase() === 'refresh') {
       const target = refreshTarget(attribute.value);
       if (target && !unchanged(target)) return deny();
      }
     }
     if ((isUrl.test(attribute.name) || endsWithUrl.test(attribute.name)) && !unchanged(attribute.value)) return deny();
    }
    if (element.tagName === 'SCRIPT' && element.getAttribute('type') === 'application/ld+json') {
     const data = JSON.parse(element.textContent || '');
     if (!structuredUrlsClean(data)) return deny();
    }
   }
   return false;
  }
 } catch { /* An unreadable context must not authorize an autonomous SDK. */ }
 return deny();
}
