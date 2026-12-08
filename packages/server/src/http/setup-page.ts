/**
 * The page the app opens in Safari to turn on protection. It guides the person through
 * iOS's own screens (download, Apple's safety wait, approving in Settings) so none of them
 * arrives as a surprise. It holds no script and nothing personal; the download button is
 * the only thing that uses the link, and it works once.
 *
 * Wording follows brand/brief.md: no "profile" or "MDM" in our own words, with one
 * exception: the "What is device management?" explainer names MDM, because iOS's own
 * screens say it and a person who sees it unexplained may stop. iOS labels the user must
 * tap are quoted exactly. The explainers are closed by default, so the page stays short.
 *
 * Every claim in "What can Phone Shade see?" is enforced by the phone itself: the setup
 * grants only the access rights in ACCESS_RIGHTS (profile-engine/src/enrollment.ts), so
 * iOS refuses erase, lock, app installs and the list of apps. Change both together.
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
details{margin-top:10px;font-size:15px}
summary{cursor:pointer;font-weight:500;padding:4px 0}
details p{margin-top:6px}
.more{margin-top:26px;display:grid;gap:4px;border-top:1px solid #E9E4D8;padding-top:14px}
.more details{margin-top:0;padding:6px 0;border-bottom:1px solid #E9E4D8}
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
    <details><summary>Why does iPhone make me wait?</summary>
      <p>Stolen Device Protection holds back big changes for an hour, so someone who learns your passcode can't make them on the spot. It's a good sign: your iPhone is looking after you. Depending on your settings and where you are, you might not see a wait at all.</p>
    </details>
  </li>
  <li><span class="n">3</span><h2>Finish in Settings.</h2>
    <p>Open Settings and tap “Profile Downloaded” near the top. Tap Install and enter your passcode.</p>
  </li>
  <li><span class="n">4</span><h2>Go back to Phone Shade.</h2>
    <p>It picks up from here by itself.</p>
  </li>
</ol>`;

const MORE = `
<section class="more" aria-label="More about this">
  <details><summary>What is device management?</summary>
    <p>iPhone may use the words “device management” or “MDM”. MDM stands for mobile device management. It's Apple's built-in way for an app like Phone Shade to switch on privacy settings for you, instead of you finding each one by hand.</p>
    <p>Schools and workplaces use the same feature. Here, you choose it, and you can remove it anytime.</p>
  </details>
  <details><summary>What can Phone Shade see and change?</summary>
    <p>Phone Shade can switch on the privacy settings you picked, and check basics like your iPhone model, iOS version, and whether a passcode is set.</p>
    <p>It can't see your messages, photos, email, contacts, or location, or which apps you have. It can't erase or lock your phone or install apps. iPhone itself enforces these limits.</p>
    <p>To block trackers, Phone Shade checks website names on your iPhone. That check stays on your phone; the names are never sent to Phone Shade.</p>
  </details>
  <details><summary>Can I undo this?</summary>
    <p>Yes, anytime. Remove it in the Phone Shade app, or in Settings under General, then VPN &amp; Device Management. Phone Shade's settings come off with it. If you switched Bluetooth off with Phone Shade, switch it back on in Settings.</p>
  </details>
</section>`;

export function setupPage(secret: string): string {
  return page(
    "Turn on Phone Shade",
    `<h1>Turn on protection.</h1>
<p class="lead">You've installed the app. Now iPhone needs your OK to let Phone Shade manage its privacy settings. It's Apple's built-in way to do this, and you can remove it anytime.</p>
${steps(`/enroll/${secret}`)}
${MORE}
<p class="note">You can close this page after step 1.</p>`,
  );
}

/** For a link already used or expired: the person is most likely mid-way, so show what's next. */
export function setupPageUsed(): string {
  return page(
    "Turn on Phone Shade",
    `<h1>This link has been used.</h1>
<p class="lead">If you've downloaded the settings, carry on from step 2. To start again, open Phone Shade and tap Start again.</p>
${steps(null)}
${MORE}`,
  );
}
