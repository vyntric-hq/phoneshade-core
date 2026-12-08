import { createHash } from "node:crypto";

/**
 * The page the app opens in Safari to turn on protection. It guides the person through
 * iOS's own screens (download, Apple's safety wait, approving in Settings) so none of them
 * arrives as a surprise. It holds no script and nothing personal. It knows where the setup
 * stands (SetupLinkState): ready, waiting to download again after iPhone's security delay,
 * done, or expired, and every state ends with a way back to the app.
 *
 * Its one script (allowed by hash in the CSP, see SETUP_SCRIPT_CSP) only formats times in the
 * phone's own clock and reveals the note under Download. Without it the page still reads.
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

/** brand/logo-mark.svg, cropped to the phone. In dark mode the frame turns off-white, as in logo-mark-white.svg. */
const MARK = `<svg class="mark" aria-hidden="true" width="25" height="44" viewBox="312 156 400 712"><defs><clipPath id="s"><path d="M416 196H608A64 64 0 0 1 672 260V764A64 64 0 0 1 608 828H416A64 64 0 0 1 352 764V260A64 64 0 0 1 416 196Z"/></clipPath></defs><g clip-path="url(#s)"><rect fill="#F5D98B" x="352" y="196" width="320" height="632"/><path fill="#5B5794" d="M352 196H672V292H660C653 362 653 438 660 512H364C371 438 371 362 364 292H352Z"/></g><g fill="#363366"><rect x="444" y="222" width="136" height="46" rx="23"/><rect x="360" y="494" width="304" height="40" rx="20"/><rect x="503" y="530" width="18" height="46"/><path fill-rule="evenodd" d="M512 570A33 33 0 1 1 512 636A33 33 0 1 1 512 570ZM512 587A16 16 0 1 0 512 619A16 16 0 1 0 512 587Z"/></g><path class="frame" fill="#363366" fill-rule="evenodd" d="M416 156H608A104 104 0 0 1 712 260V764A104 104 0 0 1 608 868H416A104 104 0 0 1 312 764V260A104 104 0 0 1 416 156ZM416 196H608A64 64 0 0 1 672 260V764A64 64 0 0 1 608 828H416A64 64 0 0 1 352 764V260A64 64 0 0 1 416 196Z"/></svg>`;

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
li>*:not(.n){grid-column:2}
li p+p{margin-top:8px}
.n{grid-row:1 / span 2;width:32px;height:32px;border-radius:50%;background:#5B5794;color:#F6F1E7;display:grid;place-items:center;font-weight:600;font-size:15px}
h2{font-size:17px;font-weight:600;margin:3px 0 2px}
.btn{display:block;margin-top:12px;text-align:center;background:#5B5794;color:#F6F1E7;text-decoration:none;font-weight:500;padding:15px;border-radius:14px}
.btn.quiet{background:transparent;color:inherit;border:1px solid currentColor}
.note{margin-top:24px;font-size:15px;opacity:.8}
.welcome{background:#F5D98B;color:#363366;border-radius:18px;padding:16px 18px;margin-bottom:22px}
.welcome h2{margin-top:0}
.welcome p+p{margin-top:8px}
.after{margin:14px 0 0}
details{margin-top:10px;font-size:15px}
summary{cursor:pointer;font-weight:500;padding:4px 0}
details p{margin-top:10px}
.more{margin-top:26px;display:grid;gap:4px;border-top:1px solid #E9E4D8;padding-top:14px}
.more details{margin-top:0;padding:6px 0;border-bottom:1px solid #E9E4D8}
.more details[open]{padding-bottom:14px}
@media (prefers-color-scheme:dark){.mark .frame{fill:#F6F1E7}body{background:#363366;color:#F6F1E7}li{background:#363366;border-color:#5B5794}.n,.btn{background:#F5D98B;color:#363366}}
`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>${STYLE}</style></head><body><main><header>${MARK}<span>Phone Shade</span></header>${body}</main></body></html>`;
}

/** Opens the app. Registered as the app's URL scheme in phoneshade-app/ios/project.yml. */
export const APP_URL = "phoneshade://setup";

const openApp = (quiet: boolean) => `<a class="btn${quiet ? " quiet" : ""}" href="${APP_URL}">Open Phone Shade</a>`;

const steps = (downloadHref: string) => `
<ol>
  <li><span class="n">1</span><h2>Download Phone Shade's settings.</h2>
    <p>Tap Download, then tap Allow.</p>
    <a class="btn" id="download" href="${downloadHref}">Download</a>
    <div class="welcome after" id="after" hidden>
      <h2>Did iPhone ask you to wait?</h2>
      <p>If Safari says it couldn't install, tap OK. That's expected while iPhone's wait runs. It should be over around <time data-in-hour>an hour from now</time>. Come back here then and tap Download again. Phone Shade can remind you too.</p>
      <p>No wait? Open Settings to finish (step 3).</p>
    </div>
  </li>
  <li><span class="n">2</span><h2>If iPhone asks you to wait</h2>
    <p>iPhone may ask you to start a security delay of about an hour. Start it. This is Apple's Stolen Device Protection, and nothing is wrong. If Safari then says it couldn't install, that's expected too.</p>
    <p>When iPhone tells you the wait is over, come back here and tap Download again. Do it soon: after about an hour, iPhone asks you to wait again.</p>
    <details><summary>Why does my iPhone make me wait?</summary>
      <p>Stolen Device Protection holds back big changes for an hour when you're away from places iPhone knows, like home, so someone who learns your passcode can't make them on the spot. It's a good sign: your iPhone is looking after you. At home, you usually won't see a wait at all.</p>
    </details>
  </li>
  <li><span class="n">3</span><h2>Finish in Settings.</h2>
    <p>Open Settings and tap “Profile Downloaded” near the top. Tap Install and enter your passcode. Not there? Tap Download again; iPhone clears downloads after a few minutes.</p>
  </li>
  <li><span class="n">4</span><h2>Go back to Phone Shade.</h2>
    <p>It picks up from here by itself.</p>
    ${openApp(true)}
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

const TITLE = "Turn on Phone Shade";

/** A link that can be downloaded. After a first download, it opens with what to do next. */
/**
 * Formats times in the phone's clock and shows the note under Download a moment after it's
 * tapped, once iOS's own sheets have had their turn. Nothing is sent anywhere.
 */
const SCRIPT = `(function(){var f=function(d){return d.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})};document.querySelectorAll("time[datetime]").forEach(function(t){t.textContent=f(new Date(t.getAttribute("datetime")))});var b=document.getElementById("download"),n=document.getElementById("after");if(b&&n)b.addEventListener("click",function(){n.querySelectorAll("time[data-in-hour]").forEach(function(t){t.textContent=f(new Date(Date.now()+36e5))});setTimeout(function(){n.hidden=false},1500)})})();`;

/** The CSP source that allows exactly SCRIPT. */
export const SETUP_SCRIPT_CSP = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;

/** After a download: when iPhone's wait should be over, if one is likely running. */
function welcomeBack(waitEndsAt: Date | null, now: Date): string {
  const when =
    waitEndsAt && waitEndsAt > now
      ? `<p>If iPhone asked you to wait, it should be over around <time datetime="${waitEndsAt.toISOString()}">${Math.ceil((waitEndsAt.getTime() - now.getTime()) / 60_000)} minutes from now</time>. Come back then and tap Download again.</p>`
      : `<p>If iPhone asked you to wait, it should be over now. Tap Download again soon, then finish in Settings.</p>`;
  return `<div class="welcome"><h2>Welcome back.</h2>${when}</div>`;
}

/** A link that can be downloaded. After a first download, it opens with what to do next. */
export function setupPage(secret: string, after: { downloadedBefore: boolean; waitEndsAt: Date | null; now: Date }): string {
  return page(
    TITLE,
    `${after.downloadedBefore ? welcomeBack(after.waitEndsAt, after.now) : ""}<h1>Turn on protection.</h1>
<p class="lead">You've installed the app. Now iPhone needs your OK to let Phone Shade manage its privacy settings. It's Apple's built-in way to do this, and you can remove it anytime.</p>
${steps(`/enroll/${secret}`)}
${MORE}
<script>${SCRIPT}</script>`,
  );
}

/** The phone finished setup with this link. */
export function setupPageDone(): string {
  return page(
    TITLE,
    `<h1>You're all set.</h1>
<p class="lead">Phone Shade's settings are on this iPhone. Go back to the app to see what's protected.</p>
${openApp(false)}`,
  );
}

/** An unknown, expired or used-up link. Nothing is wrong: the app hands out a fresh one. */
export function setupPageExpired(): string {
  return page(
    TITLE,
    `<h1>Let's get you a fresh link.</h1>
<p class="lead">This setup link has expired. Nothing is wrong. Open Phone Shade and tap Continue, and it opens a new one.</p>
${openApp(false)}
${MORE}`,
  );
}
