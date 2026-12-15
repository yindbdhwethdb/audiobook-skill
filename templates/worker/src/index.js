// Audiobook library on Cloudflare Workers + R2.
// Private sharing to known people: every route requires the SHARE_TOKEN secret,
// supplied as /s/<token>/... (works in browsers and podcast apps), an
// x-share-token header, or a cookie set after visiting a token link.
// Optionally put Cloudflare Access (email one-time PIN) in front of the
// hostname as a second layer for the web player; podcast apps use the token.
import catalog from "./catalog.js";

const SECURITY_HEADERS = {
  "x-robots-tag": "noindex, nofollow, noarchive",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "private, no-store",
};

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Returns { ok, token, rest } where rest is the path after /s/<token>.
function authorize(request, env, url) {
  const expected = env.SHARE_TOKEN || "";
  const parts = url.pathname.split("/").filter(Boolean);
  let token = null;
  let rest = url.pathname;
  if (parts[0] === "s" && parts.length >= 2) {
    token = decodeURIComponent(parts[1]);
    rest = "/" + parts.slice(2).join("/");
  } else if (request.headers.get("x-share-token")) {
    token = request.headers.get("x-share-token");
  } else if (parseCookies(request).share_token) {
    token = parseCookies(request).share_token;
  }
  return { ok: expected.length >= 16 && timingSafeEqual(token || "", expected), token, rest };
}

function xmlEscape(s) {
  return String(s).replace(/[<>&'"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
}

function findBook(id) {
  return catalog.books.find((b) => b.id === id) || null;
}

function rssFeed(book, origin, token) {
  const base = `${origin}/s/${encodeURIComponent(token)}`;
  const items = book.chapters.map((ch) => `    <item>
      <title>${xmlEscape(ch.title)}</title>
      <description>${xmlEscape(book.title)} by ${xmlEscape(book.author)}. ${xmlEscape(ch.title)}. AI narration: ${xmlEscape(book.voice)} on the ${xmlEscape(book.platform)} platform. Created ${xmlEscape(ch.createdAt)}.</description>
      <enclosure url="${base}/audio/${ch.key.split("/").map(encodeURIComponent).join("/")}" length="${ch.bytes}" type="audio/mpeg"/>
      <guid isPermaLink="false">${xmlEscape(book.id)}-chapter-${ch.n}</guid>
      <pubDate>${new Date(ch.createdAt).toUTCString()}</pubDate>
      <itunes:duration>${ch.durationSecs}</itunes:duration>
      <itunes:episode>${ch.n}</itunes:episode>
      <itunes:episodeType>full</itunes:episodeType>
      <itunes:explicit>false</itunes:explicit>
    </item>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>${xmlEscape(book.title)} — ${xmlEscape(catalog.network)}</title>
    <link>${base}/</link>
    <description>${xmlEscape(book.description)}</description>
    <language>${xmlEscape(book.language.replace("_", "-"))}</language>
    <itunes:author>${xmlEscape(book.author)}</itunes:author>
    <itunes:type>serial</itunes:type>
    <itunes:explicit>false</itunes:explicit>
    <itunes:block>Yes</itunes:block>
    <itunes:category text="Arts"><itunes:category text="Books"/></itunes:category>
${items}
  </channel>
</rss>
`;
}

// Parse a single HTTP Range header against object size.
// Returns { offset, length } or null for a full response, or "invalid".
export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  let start, end;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix <= 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return "invalid";
  return { offset: start, length: end - start + 1 };
}

async function serveDrive(request, { driveFileId, bytes, filename, contentType, disposition }) {
  if (parseRange(request.headers.get("range"), bytes) === "invalid") {
    return new Response("Range not satisfiable", {
      status: 416, headers: { ...SECURITY_HEADERS, "content-range": `bytes */${bytes}` },
    });
  }
  const upstream = await fetch(
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveFileId)}&export=download&confirm=t`,
    { headers: request.headers.get("range") ? { range: request.headers.get("range") } : {}, redirect: "follow" },
  );
  if (!upstream.ok && upstream.status !== 206) {
    return new Response("Upstream storage error", { status: 502, headers: SECURITY_HEADERS });
  }
  const headers = new Headers(SECURITY_HEADERS);
  headers.set("content-type", contentType);
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", "private, max-age=86400");
  headers.set("content-disposition", `${disposition}; filename="${filename}"`);
  for (const h of ["content-length", "content-range"]) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(request.method === "HEAD" ? null : upstream.body,
    { status: upstream.status, headers });
}

async function serveAudio(request, env, key) {
  // Google Drive storage: chapter files live in the user's Drive folder
  // shared "anyone with the link"; file IDs stay server-side in the catalog
  // and audio is proxied with the client's Range header forwarded.
  const driveChapter = catalog.books.flatMap((b) => b.chapters).find((c) => c.key === key);
  if (driveChapter && driveChapter.driveFileId) {
    return serveDrive(request, { driveFileId: driveChapter.driveFileId, bytes: driveChapter.bytes,
      filename: key.split("/").pop(), contentType: "audio/mpeg", disposition: "inline" });
  }
  // Workers KV storage (no payment method needed): whole chapter value is
  // read and the requested byte range is sliced out here.
  if (env.AUDIO_KV) {
    const buf = await env.AUDIO_KV.get(key, "arrayBuffer");
    if (!buf) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
    const size = buf.byteLength;
    const range = parseRange(request.headers.get("range"), size);
    if (range === "invalid") {
      return new Response("Range not satisfiable", {
        status: 416, headers: { ...SECURITY_HEADERS, "content-range": `bytes */${size}` },
      });
    }
    const headers = new Headers(SECURITY_HEADERS);
    headers.set("content-type", "audio/mpeg");
    headers.set("accept-ranges", "bytes");
    headers.set("cache-control", "private, max-age=86400");
    headers.set("content-disposition", `inline; filename="${key.split("/").pop()}"`);
    const body = range ? buf.slice(range.offset, range.offset + range.length) : buf;
    headers.set("content-length", String(body.byteLength));
    if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
    return new Response(request.method === "HEAD" ? null : body, { status: range ? 206 : 200, headers });
  }
  if (!env.AUDIO_BUCKET) return new Response("No AUDIO_KV or AUDIO_BUCKET binding configured", { status: 500, headers: SECURITY_HEADERS });
  const head = await env.AUDIO_BUCKET.head(key);
  if (!head) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
  const size = head.size;
  const range = parseRange(request.headers.get("range"), size);
  if (range === "invalid") {
    return new Response("Range not satisfiable", {
      status: 416,
      headers: { ...SECURITY_HEADERS, "content-range": `bytes */${size}` },
    });
  }
  const headers = new Headers(SECURITY_HEADERS);
  headers.set("content-type", "audio/mpeg");
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", "private, max-age=86400");
  if (head.httpEtag) headers.set("etag", head.httpEtag);
  headers.set("content-disposition", `inline; filename="${key.split("/").pop()}"`);
  if (request.method === "HEAD") {
    headers.set("content-length", String(range ? range.length : size));
    if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
    return new Response(null, { status: range ? 206 : 200, headers });
  }
  const object = await env.AUDIO_BUCKET.get(key, range ? { range } : undefined);
  if (!object) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
  headers.set("content-length", String(range ? range.length : size));
  if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  return new Response(object.body, { status: range ? 206 : 200, headers });
}

function publicCatalog() {
  // Strip server-side storage ids (e.g. Google Drive file ids) before
  // anything reaches a listener's browser.
  return { ...catalog, books: catalog.books.map((b) => { const { download, ...rest } = b; return { ...rest, ...(download ? { download: { filename: download.filename, bytes: download.bytes } } : {}), chapters: b.chapters.map(({ driveFileId, ...ch }) => ch) }; }) };
}

function playerHtml(token) {
  const data = JSON.stringify(publicCatalog()).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#111111">
<meta name="robots" content="noindex,nofollow">
<title>${xmlEscape(catalog.network)} — private library</title>
<style>
/* Mobile-first per Chrome Modern Web Guidance (form-factor-adaptation +
   responsive-design): 44px touch targets on coarse pointers, safe-area
   insets, dynamic viewport units, fluid type, no horizontal overflow. */
:root{color-scheme:light dark;--target:24px}
@media(pointer:coarse){:root{--target:44px}}
*{box-sizing:border-box}
html{scroll-padding-bottom:calc(11rem + env(safe-area-inset-bottom,0px));-webkit-text-size-adjust:100%}
body{font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0 auto;max-width:760px;min-height:100dvh;
 padding:20px max(16px,env(safe-area-inset-right,0px)) 20px max(16px,env(safe-area-inset-left,0px));
 line-height:1.5;overflow-wrap:break-word;-webkit-tap-highlight-color:transparent}
h1{font-size:clamp(1.4rem,1.1rem + 2vw,1.9rem);text-wrap:balance;margin:.2em 0}
h2{text-wrap:balance}p{text-wrap:pretty}
a{overflow-wrap:anywhere}
.book{border:1px solid #8884;border-radius:14px;padding:16px;margin:16px 0;container:book / inline-size}
.ch{display:flex;justify-content:space-between;align-items:center;gap:12px;width:100%;min-block-size:var(--target);
 text-align:left;padding:12px 10px;border:0;border-top:1px solid #8883;background:none;color:inherit;cursor:pointer;
 font:inherit;touch-action:manipulation;border-radius:8px}
.ch:active{background:#8882}
.ch.active{font-weight:700;background:#8882}
.ch .meta{flex:none;font-variant-numeric:tabular-nums}
.meta{opacity:.75;font-size:.92em}
#bar{position:sticky;bottom:0;background:Canvas;background:color-mix(in srgb,Canvas 88%,transparent);
 backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
 padding:10px 0 max(10px,env(safe-area-inset-bottom,0px));border-top:1px solid #8884}
#now{font-weight:600;margin-bottom:6px}
audio{width:100%;min-block-size:var(--target)}
.controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
.controls label{display:inline-flex;align-items:center;gap:6px;min-block-size:var(--target)}
select,button.ctl{font:inherit;min-block-size:var(--target);min-inline-size:var(--target);
 padding:8px 14px;border:1px solid #8886;border-radius:10px;background:none;color:inherit;touch-action:manipulation;cursor:pointer}
button.ctl:active{background:#8882}
#progress{border:1px solid #8884;border-radius:14px;padding:16px;margin:16px 0}
#progress h2{font-size:1.1rem;margin-top:0}
#progress textarea{width:100%;font:inherit;font-size:16px;padding:10px;margin:8px 0;border:1px solid #8886;border-radius:10px;background:none;color:inherit}
#progress-status{min-height:1.4em;margin:8px 0 0}
#progress-status.error{color:#c0392b;font-weight:600}
@media(max-width:480px){body{padding-top:14px}.book,#progress{padding:12px;border-radius:12px}
 .controls{gap:6px}select,button.ctl{padding:8px 10px}}
</style></head><body>
<h1>${xmlEscape(catalog.network)}</h1>
<p class="meta">Private library shared to known people. Progress is remembered on this device.</p>
<div id="books"></div>
<section id="progress">
  <h2>Progress code</h2>
  <p class="meta">Move your place to another device with plain text: export here, copy the text anywhere (notes app, chat, paper), then paste it into this box on the other device and import. Nothing is stored on the server.</p>
  <div>
    <button class="ctl" id="progress-export" type="button">Export progress</button>
    <button class="ctl" id="progress-copy" type="button">Copy</button>
  </div>
  <textarea id="progress-output" rows="3" readonly placeholder="Your exported progress text will appear here"></textarea>
  <textarea id="progress-input" rows="3" placeholder="Paste exported progress text (or just the ABP1. code line) here"></textarea>
  <div><button class="ctl" id="progress-import" type="button">Import / Resume</button></div>
  <p id="progress-status" class="meta" aria-live="polite"></p>
</section>
<div id="bar">
  <div id="now" class="meta">Choose a chapter</div>
  <audio id="player" controls preload="metadata"></audio>
  <div class="controls">
    <label>Speed <select id="speed"><option>0.75</option><option>1</option><option>1.25</option><option>1.5</option><option>1.75</option><option>2</option></select></label>
    <label>Sleep <select id="sleep"><option value="0">off</option><option value="10">10 min</option><option value="20">20 min</option><option value="30">30 min</option><option value="45">45 min</option><option value="60">60 min</option></select></label>
    <button class="ctl" id="prev">Previous</button><button class="ctl" id="next">Next</button>
  </div>
</div>
<script>
const CATALOG=${data};
const TOKEN=${JSON.stringify(token)};
const player=document.getElementById('player');
const now=document.getElementById('now');
let current=null, sleepTimer=null;
const fmt=s=>Math.floor(s/3600)+'h '+String(Math.floor(s%3600/60)).padStart(2,'0')+'m';
const store={get(k){try{return JSON.parse(localStorage.getItem(k))}catch{return null}},set(k,v){localStorage.setItem(k,JSON.stringify(v))}};
function audioUrl(ch){return '/s/'+encodeURIComponent(TOKEN)+'/audio/'+ch.key.split('/').map(encodeURIComponent).join('/')}
function play(book,ch,autoplay=true,startAt=null){
  current={book,ch};
  document.querySelectorAll('.ch').forEach(el=>el.classList.toggle('active',el.dataset.id===book.id+':'+ch.n));
  now.textContent=book.title+' — '+ch.title+' ('+fmt(ch.durationSecs)+')';
  if('mediaSession' in navigator){try{navigator.mediaSession.metadata=new MediaMetadata({title:ch.title,artist:book.author,album:book.title});
   navigator.mediaSession.setActionHandler('previoustrack',()=>step(-1));
   navigator.mediaSession.setActionHandler('nexttrack',()=>step(1));
   navigator.mediaSession.setActionHandler('seekbackward',d=>{player.currentTime=Math.max(0,player.currentTime-(d.seekOffset||15))});
   navigator.mediaSession.setActionHandler('seekforward',d=>{player.currentTime=Math.min(player.duration||1e9,player.currentTime+(d.seekOffset||15))});}catch(e){}}
  player.src=audioUrl(ch);
  player.playbackRate=Number(document.getElementById('speed').value);
  const saved=startAt!==null?startAt:store.get('pos:'+book.id+':'+ch.n);
  player.addEventListener('loadedmetadata',function once(){
    player.removeEventListener('loadedmetadata',once);
    if(startAt!==null){
      if(saved>0)player.currentTime=Math.min(saved,Math.max(0,player.duration-1));
    }else if(saved&&saved>5&&saved<player.duration-10)player.currentTime=saved;
    if(autoplay){const p=player.play();if(p&&p.catch)p.catch(()=>{});}
  });
  store.set('last',{book:book.id,n:ch.n});
}
player.addEventListener('timeupdate',()=>{
  if(current&&Math.floor(player.currentTime)%5===0)
    store.set('pos:'+current.book.id+':'+current.ch.n,player.currentTime);
});
player.addEventListener('pause',()=>{
  if(current&&player.currentTime>0)
    store.set('pos:'+current.book.id+':'+current.ch.n,player.currentTime);
});
player.addEventListener('ended',()=>step(1));
function step(d){
  if(!current)return;
  const i=current.book.chapters.findIndex(c=>c.n===current.ch.n);
  const next=current.book.chapters[i+d];
  if(next)play(current.book,next);
}
document.getElementById('next').onclick=()=>step(1);
document.getElementById('prev').onclick=()=>step(-1);
document.getElementById('speed').onchange=e=>{player.playbackRate=Number(e.target.value);store.set('speed',e.target.value)};
document.getElementById('sleep').onchange=e=>{
  clearTimeout(sleepTimer);
  const mins=Number(e.target.value);
  if(mins)sleepTimer=setTimeout(()=>player.pause(),mins*60000);
};
const savedSpeed=store.get('speed');
if(savedSpeed)document.getElementById('speed').value=savedSpeed;
const root=document.getElementById('books');
for(const book of CATALOG.books){
  const div=document.createElement('section');div.className='book';
  const total=book.chapters.reduce((a,c)=>a+c.durationSecs,0);
  div.innerHTML='<h2></h2><p class="meta"></p><p></p><p class="meta"></p>';
  div.querySelector('h2').textContent=book.title;
  div.querySelectorAll('p')[0].textContent=book.column+' · '+book.author+' · '+book.chapters.length+' chapters · '+fmt(total);
  div.querySelectorAll('p')[1].textContent=book.description;
  const feed='/s/'+encodeURIComponent(TOKEN)+'/feed/'+book.id+'.xml';
  div.querySelectorAll('p')[2].innerHTML='Podcast app feed (add by URL): <a></a>';
  const a=div.querySelector('a');a.href=feed;a.textContent=location.origin+feed;
  if(book.download){const dp=document.createElement('p');const da=document.createElement('a');
    da.href='/s/'+encodeURIComponent(TOKEN)+'/download/'+book.id+'.zip';
    da.textContent='Download full audiobook zip ('+Math.round(book.download.bytes/1048576)+' MB, resumable)';
    dp.appendChild(da);div.appendChild(dp);}
  for(const ch of book.chapters){
    const b=document.createElement('button');b.className='ch';b.dataset.id=book.id+':'+ch.n;
    b.innerHTML='<span></span><span class="meta"></span>';
    b.children[0].textContent=ch.n+'. '+ch.title;
    b.children[1].textContent=fmt(ch.durationSecs);
    b.onclick=()=>play(book,ch);
    div.appendChild(b);
  }
  root.appendChild(div);
}
// --- Progress code: plain-text export/import, no server storage ---
// Format: a human-readable line, then "ABP1." + base64url(JSON
// {v:1, book, n, t, s, p, u}) where t=position secs, s=speed,
// p={chapter n: position secs}, u=updated epoch secs.
const progressOutput=document.getElementById('progress-output');
const progressInput=document.getElementById('progress-input');
const progressStatus=document.getElementById('progress-status');
function progressMessage(text,isError){
  progressStatus.textContent=text;
  progressStatus.classList.toggle('error',!!isError);
}
function fmtClock(s){
  s=Math.max(0,Math.round(s));
  const h=Math.floor(s/3600),m=Math.floor(s%3600/60),sec=s%60;
  const mm=h?String(m).padStart(2,'0'):String(m);
  return (h?h+':':'')+mm+':'+String(sec).padStart(2,'0');
}
function b64urlEncode(text){
  const bytes=new TextEncoder().encode(text);
  let bin='';
  bytes.forEach(b=>{bin+=String.fromCharCode(b)});
  return btoa(bin).replace(/\\+/g,'-').replace(/\\\//g,'_').replace(/=+$/,'');
}
function b64urlDecode(code){
  const b64=code.replace(/-/g,'+').replace(/_/g,'/');
  const bin=atob(b64+'='.repeat((4-b64.length%4)%4));
  const bytes=Uint8Array.from(bin,c=>c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function exportProgress(){
  let book,ch,t;
  if(current){
    book=current.book;ch=current.ch;t=player.currentTime||0;
    if(t>0)store.set('pos:'+book.id+':'+ch.n,t);
  }else{
    const lastSaved=store.get('last');
    book=lastSaved&&CATALOG.books.find(b=>b.id===lastSaved.book);
    ch=book&&book.chapters.find(c=>c.n===lastSaved.n);
    if(!ch){progressMessage('Choose a chapter first, then export your progress.',true);return null;}
    t=Number(store.get('pos:'+book.id+':'+ch.n))||0;
  }
  const speed=Number(document.getElementById('speed').value)||1;
  const positions={};
  for(const c of book.chapters){
    const v=Number(store.get('pos:'+book.id+':'+c.n));
    if(Number.isFinite(v)&&v>0)positions[c.n]=Math.round(v);
  }
  if(t>0)positions[ch.n]=Math.round(t);
  const payload={v:1,book:book.id,n:ch.n,t:Math.round(t),s:speed,p:positions,u:Math.floor(Date.now()/1000)};
  const human=book.title+' — '+ch.title+' ('+ch.n+'/'+book.chapters.length+'), '
    +fmtClock(t)+' / '+fmtClock(ch.durationSecs)+', speed '+speed;
  const text=human+'\\nABP1.'+b64urlEncode(JSON.stringify(payload));
  progressOutput.value=text;
  progressMessage('Exported. Copy this text anywhere, then paste it on the other device.');
  return text;
}
document.getElementById('progress-export').onclick=()=>{
  if(exportProgress()){progressOutput.focus();progressOutput.select();}
};
document.getElementById('progress-copy').onclick=async()=>{
  const text=progressOutput.value||exportProgress();
  if(!text)return;
  try{
    await navigator.clipboard.writeText(text);
    progressMessage('Copied. Paste it into the Progress code box on the other device.');
  }catch(e){
    progressOutput.focus();progressOutput.select();
    let copied=false;
    try{copied=document.execCommand('copy');}catch(err){}
    progressMessage(copied?'Copied. Paste it into the Progress code box on the other device.'
      :'Copy failed — the text is selected, copy it manually.',!copied);
  }
};
function importProgress(){
  const match=/ABP1\\.([A-Za-z0-9_-]+)/.exec(progressInput.value||'');
  let data=null;
  try{
    if(!match)throw new Error('no code');
    data=JSON.parse(b64urlDecode(match[1]));
  }catch(e){
    progressMessage('That does not look like a valid progress code — nothing was changed. Paste the whole exported text or just the ABP1. line.',true);
    return;
  }
  const book=data&&data.v===1&&CATALOG.books.find(b=>b.id===data.book);
  const ch=book&&book.chapters.find(c=>c.n===data.n);
  const t=Number(data&&data.t);
  if(!ch||!Number.isFinite(t)||t<0){
    progressMessage('That progress code is for a book or chapter not in this library — nothing was changed.',true);
    return;
  }
  // Validate everything before changing anything; imported values win.
  const speedRaw=Number(data.s);
  const speed=Number.isFinite(speedRaw)&&speedRaw>0?Math.min(3,Math.max(0.5,speedRaw)):null;
  const positions={};
  if(data.p&&typeof data.p==='object'){
    for(const key of Object.keys(data.p)){
      const c=book.chapters.find(x=>x.n===Number(key));
      const v=Number(data.p[key]);
      if(c&&Number.isFinite(v)&&v>=0)positions[c.n]=Math.min(v,c.durationSecs);
    }
  }
  const position=Math.min(t,ch.durationSecs);
  for(const key of Object.keys(positions))store.set('pos:'+book.id+':'+key,positions[key]);
  store.set('pos:'+book.id+':'+ch.n,position);
  store.set('last',{book:book.id,n:ch.n});
  if(speed){
    const speedSelect=document.getElementById('speed');
    if(!Array.from(speedSelect.options).some(o=>Number(o.value)===speed)){
      const opt=document.createElement('option');opt.textContent=String(speed);speedSelect.appendChild(opt);
    }
    speedSelect.value=String(speed);
    store.set('speed',String(speed));
  }
  play(book,ch,true,position);
  progressMessage('Imported: '+book.title+' — '+ch.title+' at '+fmtClock(position)
    +' / '+fmtClock(ch.durationSecs)+(speed?', speed '+speed:'')+'. Press play if it did not start.');
}
document.getElementById('progress-import').onclick=importProgress;
const last=store.get('last');
if(last){const book=CATALOG.books.find(b=>b.id===last.book);const ch=book&&book.chapters.find(c=>c.n===last.n);if(ch)play(book,ch,false);}
</script></body></html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return new Response("ok", { headers: SECURITY_HEADERS });
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: SECURITY_HEADERS });

    const auth = authorize(request, env, url);
    if (!auth.ok) {
      return new Response("Private library. Open the share link you were sent.", {
        status: 401, headers: SECURITY_HEADERS,
      });
    }
    const setCookie = `share_token=${encodeURIComponent(auth.token)}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`;

    if (auth.rest === "/" || auth.rest === "") {
      return new Response(playerHtml(auth.token), {
        headers: { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8", "set-cookie": setCookie },
      });
    }
    if (auth.rest === "/catalog.json") {
      return Response.json(publicCatalog(), { headers: { ...SECURITY_HEADERS, "set-cookie": setCookie } });
    }
    const feedMatch = /^\/feed\/([a-z0-9-]+)\.xml$/.exec(auth.rest);
    if (feedMatch) {
      const book = findBook(feedMatch[1]);
      if (!book) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
      return new Response(rssFeed(book, url.origin, auth.token), {
        headers: { ...SECURITY_HEADERS, "content-type": "application/rss+xml; charset=utf-8" },
      });
    }
    const dlMatch = /^\/download\/([a-z0-9-]+)\.zip$/.exec(auth.rest);
    if (dlMatch) {
      const book = findBook(dlMatch[1]);
      if (!book || !book.download || !book.download.driveFileId) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
      return serveDrive(request, { driveFileId: book.download.driveFileId, bytes: book.download.bytes,
        filename: book.download.filename, contentType: "application/zip", disposition: "attachment" });
    }
    if (auth.rest.startsWith("/audio/")) {
      const key = auth.rest.slice("/audio/".length).split("/").map(decodeURIComponent).join("/");
      // Only catalogued chapter keys may be served.
      const known = catalog.books.some((b) => b.chapters.some((c) => c.key === key));
      if (!known) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
      return serveAudio(request, env, key);
    }
    return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
  },
};
