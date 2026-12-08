/**
 * The page the app opens in Safari to turn on protection. It guides the person through
 * iOS's own screens (download, Apple's safety wait, approving in Settings) so none of them
 * arrives as a surprise. It holds no script and nothing personal; the download button is
 * the only thing that uses the link, and it works once.
 *
 * Wording follows brand/brief.md: no "profile" or "MDM" in our own words. iOS labels the
 * user must tap are quoted exactly, because that is what they will see.
 */

const MARK = `<svg aria-hidden="true" width="44" height="44" viewBox="352 196 320 632"><defs><clipPath id="s"><path d="M416 196H608A64 64 0 0 1 672 260V764A64 64 0 0 1 608 828H416A64 64 0 0 1 352 764V260A64 64 0 0 1 416 196Z"/></clipPath></defs><g clip-path="url(#s)"><rect fill="#F5D98B" x="352" y="196" width="320" height="632"/><path fill="#5B5794" d="M352 196H672V292H660C653 362 653 438 660 512H364C371 438 371 362 364 292H352Z"/></g><rect fill="#363366" x="444" y="222" width="136" height="46" rx="23"/></svg>`;

const STYLE = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;font:17px/1.45 -apple-system,"SF Pro Text",Inter,system-ui,sans-serif;background:#F6F1E7;color:#363366;-webkit-text-size-adjust:100%}
main{max-width:34rem;margin:0 auto;padding:28px 22px 48px}
header{display:flex;align-items:center;gap:10px;font-weight:600;font-size:19px;margin-bottom:22px}
h1{font-size:28px;line-height:1.2;font-weight:600;margin:0 0 10px}
p{margin:0}
.lead{margin-bottom:26px}
ol{list-style:none;margin:0;padding:0;display:grid;gap:14px}
li{background:#F6F1E7;border:1px solid #E9E4D8;border-radius:18px;padding:18px;display:grid;grid-template-columns:32px 1fr;gap:4px 14px}
.n{grid-row:span 3;width:32px;height:32px;border-radius:50%;background:#5B5794;color:#F6F1E7;display:grid;place-items:center;font-weight:600;font-size:15px}
h2{font-size:17px;font-weight:600;margin:3px 0 2px}
.btn{display:block;margin-top:12px;text-align:center;background:#5B5794;color:#F6F1E7;text-decoration:none;font-weight:500;padding:15px;border-radius:14px}
.note{margin-top:24px;font-size:15px;opacity:.8}
@media (prefers-color-scheme:dark){body{background:#363366;color:#F6F1E7}li{background:#363366;border-color:#5B5794}.n,.btn{background:#F5D98B;color:#363366}}
`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>${STYLE}</style></head><body><main><header>${MARK}<span>Phone Shade</span></header>${body}</main></body></html>`;
}

const steps = (downloadHref: string | null) => `
<ol>
  <li><span class="n">1</span><h2>Download Phone Shade's settings.</h2>
    <p>Tap Download, then tap Allow.</p>
    ${downloadHref ? `<a class="btn" href="${downloadHref}">Download</a>` : `<p>You've already done this step.</p>`}
  </li>
  <li><span class="n">2</span><h2>iPhone may ask you to wait.</h2>
    <p>With Stolen Device Protection on, iPhone adds a safety wait of about an hour. This is Apple's own protection, and nothing is wrong. Tap to start the wait; iPhone tells you when it's over.</p>
  </li>
  <li><span class="n">3</span><h2>Finish in Settings.</h2>
    <p>Open Settings and tap “Profile Downloaded” near the top. Tap Install and enter your passcode.</p>
  </li>
  <li><span class="n">4</span><h2>Go back to Phone Shade.</h2>
    <p>It picks up from here by itself.</p>
  </li>
</ol>`;

export function setupPage(secret: string): string {
  return page(
    "Turn on Phone Shade",
    `<h1>Turn on protection.</h1>
<p class="lead">You've installed the app. Now iPhone needs your OK to let Phone Shade manage its privacy settings. It's Apple's built-in way to do this, and you can remove it anytime.</p>
${steps(`/enroll/${secret}`)}
<p class="note">You can close this page after step 1.</p>`,
  );
}

/** For a link already used or expired: the person is most likely mid-way, so show what's next. */
export function setupPageUsed(): string {
  return page(
    "Turn on Phone Shade",
    `<h1>This link has been used.</h1>
<p class="lead">If you've downloaded the settings, carry on from step 2. To start again, open Phone Shade and tap Start again.</p>
${steps(null)}`,
  );
}
