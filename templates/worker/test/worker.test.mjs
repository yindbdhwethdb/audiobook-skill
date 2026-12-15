// Local tests with a mock R2 bucket: node test/worker.test.mjs
import worker, { parseRange } from "../src/index.js";
import catalog from "../src/catalog.json" with { type: "json" };

const TOKEN = "test-token-0123456789abcdef0123456789";
const ch = catalog.books[0].chapters[0];
const AUDIO = new Uint8Array(1000).map((_, i) => i % 256);

const bucket = {
  async head(key) {
    return key === ch.key ? { size: AUDIO.length, httpEtag: '"abc"' } : null;
  },
  async get(key, opts) {
    if (key !== ch.key) return null;
    const { offset = 0, length = AUDIO.length } = opts?.range ?? {};
    return { body: AUDIO.slice(offset, offset + length) };
  },
};
// mock Google Drive download endpoint for the proxy branch
globalThis.fetch = async (url, init) => {
  const range = init?.headers?.range;
  if (range === "bytes=100-199") {
    return new Response(AUDIO.slice(100, 200), { status: 206,
      headers: { "content-length": "100", "content-range": "bytes 100-199/1000" } });
  }
  return new Response(AUDIO, { status: 200, headers: { "content-length": "1000" } });
};
const kv = { async get(key, type) { return key === ch.key ? AUDIO.buffer.slice(0) : null; } };
const env = { SHARE_TOKEN: TOKEN, AUDIO_KV: kv };
const call = (path, init) => worker.fetch(new Request("https://listen.example.com" + path, init), env);

let failed = 0;
const check = (name, cond) => { console.log(cond ? "ok  " : "FAIL", name); if (!cond) failed++; };

// range parsing
check("range open", JSON.stringify(parseRange("bytes=100-", 1000)) === '{"offset":100,"length":900}');
check("range closed", JSON.stringify(parseRange("bytes=100-199", 1000)) === '{"offset":100,"length":100}');
check("range suffix", JSON.stringify(parseRange("bytes=-50", 1000)) === '{"offset":950,"length":50}');
check("range invalid", parseRange("bytes=2000-", 1000) === "invalid");
check("range none", parseRange(null, 1000) === null);

// auth
check("no token -> 401", (await call("/")).status === 401);
check("wrong token -> 401", (await call("/s/wrong-token-0123456789abcdef/")).status === 401);

// player page
const page = await call(`/s/${TOKEN}/`);
const html = await page.text();
check("player 200", page.status === 200);
check("player lists book", html.includes("Example Book"));
check("player sets cookie", (page.headers.get("set-cookie") || "").includes("share_token="));
check("cookie auth works", (await call("/", { headers: { cookie: `share_token=${TOKEN}` } })).status === 200);

// progress code export/import UI
for (const id of ["progress-export", "progress-copy", "progress-output", "progress-input", "progress-import", "progress-status"]) {
  check(`progress UI #${id}`, html.includes(`id="${id}"`));
}
check("progress section labelled", html.includes("Progress code"));
check("progress code prefix ABP1.", html.includes("ABP1."));
check("progress export/import handlers", html.includes("exportProgress") && html.includes("importProgress"));
check("progress copy uses clipboard with fallback", html.includes("navigator.clipboard.writeText") && html.includes("execCommand('copy')"));
check("progress import is tolerant of surrounding text", html.includes("/ABP1\\.([A-Za-z0-9_-]+)/"));
check("progress invalid code error message", html.includes("nothing was changed"));
const inlineScript = html.split("<script>")[1].split("</script>")[0];
let scriptCompiles = true;
try { new Function(inlineScript); } catch { scriptCompiles = false; }
check("player inline script compiles", scriptCompiles);
check("player html has no drive file ids", !html.includes("driveFileId"));
const catalogJson = await (await call(`/s/${TOKEN}/catalog.json`)).text();
check("catalog.json has no drive file ids", !catalogJson.includes("driveFileId"));

// progress code format: ABP1. + base64url(JSON {v,book,n,t,s,p,u}) round-trips
const payload = { v: 1, book: "example-book", n: 2, t: 843, s: 1.25, p: { 1: 1700, 2: 843 }, u: 1765810000 };
const code = "ABP1." + Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
check("progress code is one plain-text line", /^ABP1\.[A-Za-z0-9_-]+$/.test(code));
const found = /ABP1\.([A-Za-z0-9_-]+)/.exec(`some notes\nExample Book — Chapter two, 14:03 / 30:00, speed 1.25\n${code}\nmore text`);
check("progress code found inside surrounding text", !!found);
check("progress code payload round-trips",
  JSON.stringify(JSON.parse(Buffer.from(found[1], "base64url").toString("utf8"))) === JSON.stringify(payload));

// RSS feed
const feed = await call(`/s/${TOKEN}/feed/example-book.xml`);
const xml = await feed.text();
check("feed 200 rss", feed.status === 200 && xml.includes("<rss"));
check("feed has 2 items", (xml.match(/<item>/g) || []).length === 2);
check("feed is blocked from directories", xml.includes("<itunes:block>Yes</itunes:block>"));
check("feed enclosures carry token", xml.includes(`/s/${TOKEN}/audio/books/example-book/chapters/`));

// audio streaming
const audioPath = `/s/${TOKEN}/audio/${ch.key}`;
const full = await call(audioPath);
check("audio full 200", full.status === 200 && full.headers.get("content-length") === "1000");
const part = await call(audioPath, { headers: { range: "bytes=100-199" } });
const partBody = new Uint8Array(await part.arrayBuffer());
check("audio range 206", part.status === 206 && part.headers.get("content-range") === "bytes 100-199/1000");
check("audio range bytes correct", partBody.length === 100 && partBody[0] === 100 && partBody[99] === 199);
check("audio bad range 416", (await call(audioPath, { headers: { range: "bytes=99999999-" } })).status === 416);
check("unknown key 404", (await call(`/s/${TOKEN}/audio/books/nope.mp3`)).status === 404);
check("head works", (await call(audioPath, { method: "HEAD" })).status === 200);

const drivePart = await call(audioPath, { headers: { range: "bytes=100-199" } });
check("drive proxy range 206", drivePart.status === 206 && drivePart.headers.get("content-range") === "bytes 100-199/1000");

console.log(failed ? `\n${failed} FAILURES` : "\nall tests passed");
process.exit(failed ? 1 : 0);
