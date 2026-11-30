// A fake SlidevGuest for UI development and tests (`?mock`). It walks through
// the real phases in ~5 s, streams plausible logs, and serves a same-origin
// blob: page per previewUrl() that renders the slides roughly and speaks the
// same embed protocol as Slidev (postMessage {target:"slidev", type:"navigate"}
// in, {target:"slidev", navState} out, plus window.__slidev__.nav).
import { sha256Hex, toBytes } from "../project/hash.ts";
import { ENTRY, IMAGE_FILES, projectPath, reservedFolder, within } from "../project/paths.ts";
import type { GuestFileChange, GuestPhase, GuestStatus, GuestTerminal, SlidevGuest } from "./types.ts";

declare global {
	interface Window {
		__mockWrites?: number;
		__mockLastWrite?: string;
		/** The mock guest's /work: path -> bytes. */
		__mockFs?: Map<string, Uint8Array>;
		/** Change a file as if something in the guest had (Slidev's side editor, a shell): the page hears of it. */
		__mockGuestWrite?: (path: string, text: string | null) => void;
		/** Set: the next project syncs fail with this message before changing anything (the real guest's preflight). */
		__mockSyncFail?: string;
	}
}

const MOCK_PACKAGE = JSON.stringify({ name: "unslidev-guest", private: true, type: "module", dependencies: { "@slidev/cli": "53.1.0" } }, null, 2) + "\n";

const CHANNEL = "unslidev-mock";

const BOOT_LOG = [
	"[    0.000000] Linux version 6.18.0-unkernel (wasm32) #1 SMP PREEMPT",
	"[    0.000000] Command line: console=hvc0 root=/dev/vda ro quiet",
	"[    0.000412] smp: Bringing up secondary CPUs ...",
	"[    0.001983] smp: Brought up 1 node, 4 CPUs",
	"[    0.012001] virtio_blk virtio0: [vda] 196608 512-byte logical blocks",
	"[    0.019144] EXT4-fs (vda): mounted filesystem readonly",
	"[    0.031337] Run /sbin/init as init process",
	"OpenRC 0.55 is starting up Linux 6.18.0-unkernel (wasm32)",
	" * Mounting /proc ... [ ok ]",
	" * Mounting devtmpfs on /dev ... [ ok ]",
];
const MOUNT_LOG = [
	"[    1.204711] erofs: (device vdb): mounted with root inode @ nid 36.",
	" * Mounting slidev runtime on /opt/slidev ... [ ok ]",
	"node v24.11.1",
];
const START_LOG = [
	"$ slidev dev /work/slides.md --port 3030 --bind 0.0.0.0",
	"",
	"  ●■▲",
	"  Slidev  v53.1.0",
	"",
	"  theme       @slidev/theme-default",
	"  css engine  unocss",
	"  entry       /work/slides.md",
	"",
	"  public slide show   > http://localhost:3030/",
	"  presenter mode      > http://localhost:3030/presenter/",
	"  slides overview     > http://localhost:3030/overview/",
	"",
];

function mockPage(markdown: string, path: string): string {
	const data = JSON.stringify({ markdown, path, channel: CHANNEL }).replace(/</g, "\\u003c");
	return `<!doctype html><html><head><meta charset="utf-8"><title>Mock Slidev</title>
<style>
html,body{margin:0;height:100%;background:#121212;color:#181818;font:16px/1.5 ui-sans-serif,system-ui,sans-serif;overflow:hidden}
#stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}
.slide{position:relative;width:min(100vw,calc(100vh*16/9));height:min(100vh,calc(100vw*9/16));background:#fff;box-sizing:border-box;padding:6% 7%;overflow:hidden;container-type:size}
.slide h1{font-size:7cqh;margin:0 0 4cqh;line-height:1.1}
.slide p,.slide li,.slide td,.slide th{font-size:3.6cqh}
.slide pre{background:#f4f4f5;border-radius:1cqh;padding:2cqh 3cqh;font-size:3cqh;overflow:hidden}
.slide table{border-collapse:collapse}.slide td,.slide th{border-bottom:1px solid #ddd;padding:.6cqh 2cqh;text-align:left}
.badge{position:absolute;right:2cqh;bottom:1.5cqh;font:600 2.4cqh ui-monospace,monospace;color:#888;letter-spacing:.05em}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;padding:24px;overflow:auto;position:absolute;inset:0;align-content:start}
.grid .slide{width:100%;height:auto;aspect-ratio:16/9;cursor:pointer}
.presenter{position:absolute;inset:0;display:grid;grid-template-columns:2fr 1fr;gap:16px;padding:16px;color:#ddd}
.presenter .slide{width:100%;height:auto;aspect-ratio:16/9}
</style></head><body><div id="stage"></div><script>
const D=${data};
let md=D.markdown, cur=1;
const esc=s=>s.replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));
function split(src){const L=src.split(/\\r?\\n/),out=[];let buf=[],i=0;
 const push=()=>{out.push(buf);buf=[]};
 for(;i<L.length;i++){const l=L[i];
  if(l.startsWith("---")){if(buf.length||out.length)push();if(l[3]!=="-"&&L[i+1]&&L[i+1].trim()){for(i++;i<L.length&&L[i].trimEnd()!=="---";i++){}}continue}
  if(/^\\s*\`{3,}/.test(l)){buf.push(l);for(i++;i<L.length;i++){buf.push(L[i]);if(/^\\s*\`{3,}/.test(L[i]))break}continue}
  buf.push(l)}
 push();return out.filter((s,k)=>k>0||s.some(x=>x.trim()))}
function render(lines){let h="",inCode=false,list=false,table=false;
 const close=()=>{if(list){h+="</ul>";list=false}if(table){h+="</table>";table=false}};
 for(const raw of lines){const l=raw.replace(/<[^>]*>/g,"");
  if(/^\\s*\`{3,}/.test(raw)){if(inCode){h+="</pre>";inCode=false}else{close();h+="<pre>";inCode=true}continue}
  if(inCode){h+=esc(raw)+"\\n";continue}
  let m;
  if((m=/^#{1,6}\\s+(.*)/.exec(l))){close();h+="<h1>"+esc(m[1])+"</h1>";continue}
  if((m=/^\\s*[-*]\\s+(.*)/.exec(l))){if(!list){close();h+="<ul>";list=true}h+="<li>"+esc(m[1].replace(/[*\`]/g,""))+"</li>";continue}
  if(/^\\|/.test(l)){if(/^\\|[\\s:|-]+\\|$/.test(l))continue;if(!table){close();h+="<table>";table=true}h+="<tr>"+l.split("|").slice(1,-1).map(c=>"<td>"+esc(c.trim().replace(/\`/g,""))+"</td>").join("")+"</tr>";continue}
  if(/^::\\w+::$/.test(l.trim())||!l.trim()){close();continue}
  close();h+="<p>"+esc(l.replace(/[*\`]/g,""))+"</p>"}
 close();return h}
const slides=()=>split(md);
function slideHtml(i,total){return '<div class="slide" data-no="'+(i+1)+'">'+render(slides()[i]||[])+'<div class="badge">MOCK '+(i+1)+' / '+total+'</div></div>'}
function view(){const S=slides(),n=S.length,p=D.path.split("?")[0];const st=document.getElementById("stage");
 cur=Math.max(1,Math.min(cur,n||1));
 if(p.startsWith("/overview")){st.innerHTML='<div class="grid">'+S.map((_,i)=>slideHtml(i,n)).join("")+'</div>';return}
 if(p.startsWith("/presenter")){st.innerHTML='<div class="presenter">'+slideHtml(cur-1,n)+'<div>'+(cur<n?slideHtml(cur,n):"")+'<p>Presenter (mock) &middot; slide '+cur+'</p></div></div>';return}
 st.innerHTML=slideHtml(cur-1,n)}
function state(){parent!==window&&parent.postMessage({target:"slidev",clientId:"mock",navState:{no:cur,clicks:0,hasNext:cur<slides().length,hasPrev:cur>1}},"*")}
function go(no){cur=+no||1;view();state()}
const m0=/^\\/(?:presenter\\/)?(\\d+)/.exec(D.path);if(m0)cur=+m0[1];
window.__slidev__={nav:{go,next:()=>go(cur+1),prev:()=>go(cur-1),get currentSlideNo(){return cur},get total(){return slides().length}}};
addEventListener("message",e=>{const d=e.data;if(d&&d.target==="slidev"&&d.type==="navigate"){if(d.no)go(d.no);else if(d.operation==="next")go(cur+1);else if(d.operation==="prev")go(cur-1)}});
addEventListener("keydown",e=>{if(e.key==="ArrowRight"||e.key===" ")go(cur+1);if(e.key==="ArrowLeft")go(cur-1)});
new BroadcastChannel(D.channel).onmessage=e=>{if(e.data&&e.data.type==="slides"){md=e.data.markdown;view();state()}};
view();state();
</script></body></html>`;
}

export function createMockGuest(): SlidevGuest {
	const statusSubs = new Set<(s: GuestStatus) => void>();
	const logSubs = new Set<(t: string) => void>();
	const channel = new BroadcastChannel(CHANNEL);
	let markdown = "";
	let t0 = 0;
	let status: GuestStatus = { phase: "idle", message: "Not started", elapsedMs: 0 };
	let timers: ReturnType<typeof setTimeout>[] = [];
	window.__mockWrites = 0;
	const fs = new Map<string, Uint8Array>([["package.json", toBytes(MOCK_PACKAGE)]]);
	window.__mockFs = fs;
	const changeSubs = new Set<(c: GuestFileChange[]) => void>();
	let up = false;
	const tick = () => new Promise((r) => setTimeout(r, 30));
	const slidesChanged = () => {
		markdown = new TextDecoder().decode(fs.get(ENTRY) ?? new Uint8Array());
		channel.postMessage({ type: "slides", markdown });
	};
	window.__mockGuestWrite = (path, text) => {
		const p = projectPath(path);
		if (text === null) fs.delete(p);
		else fs.set(p, toBytes(text));
		if (p === ENTRY) slidesChanged();
		const change = { path: p, bytes: text === null ? null : toBytes(text) };
		for (const cb of changeSubs) cb([change]);
	};

	const set = (phase: GuestPhase, message: string, progress?: number, restarting?: boolean) => {
		status = { phase, message, progress, restarting, elapsedMs: t0 ? Math.round(performance.now() - t0) : 0 };
		for (const cb of statusSubs) cb(status);
	};
	const log = (text: string) => {
		for (const cb of logSubs) cb(text);
	};
	const at = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));

	return {
		get status() {
			return status;
		},
		onStatus(cb) {
			statusSubs.add(cb);
			return () => statusSubs.delete(cb);
		},
		onLog(cb) {
			logSubs.add(cb);
			return () => logSubs.delete(cb);
		},
		start(md, files) {
			markdown = md;
			for (const [p, b] of files ?? []) fs.set(p, b);
			if (!files?.has(ENTRY)) fs.set(ENTRY, toBytes(md));
			t0 = performance.now();
			return new Promise<void>((resolve) => {
				set("checking", "Checking browser support");
				at(300, () => set("booting", "Downloading kernel", 0));
				for (let i = 1; i <= 5; i++) at(300 + i * 160, () => set("booting", "Downloading kernel", i / 5));
				BOOT_LOG.forEach((l, i) => at(1200 + i * 70, () => log(l + "\n")));
				at(1200, () => set("booting", "Booting Linux"));
				at(2000, () => set("mounting", "Mounting Slidev runtime image"));
				MOUNT_LOG.forEach((l, i) => at(2100 + i * 200, () => log(l + "\n")));
				at(2800, () => set("starting", "Starting slidev dev server"));
				START_LOG.forEach((l, i) => at(3000 + i * 120, () => log(l + "\n")));
				at(4800, () => {
					up = true;
					set("ready", "Slidev dev server is ready");
					resolve();
				});
			});
		},
		writeSlides(md) {
			return this.writeFile(ENTRY, md);
		},
		async writeFile(path, data) {
			const p = projectPath(path);
			fs.set(p, toBytes(data));
			if (p !== ENTRY) {
				await tick();
				log(`[vite] (client) hmr update /${p}\n`);
				return;
			}
			const md = new TextDecoder().decode(fs.get(p));
			markdown = md;
			window.__mockWrites = (window.__mockWrites ?? 0) + 1;
			window.__mockLastWrite = md;
			await new Promise((r) => setTimeout(r, 60));
			log(`[vite] (client) hmr update /slides.md (x${window.__mockWrites})\n`);
			channel.postMessage({ type: "slides", markdown: md });
		},
		previewUrl(path = "/") {
			return URL.createObjectURL(new Blob([mockPage(markdown, path)], { type: "text/html" }));
		},
		async exec(cmd) {
			return { stdout: `mock: ${cmd}\n`, stderr: "", exitCode: 0 };
		},
		async listFiles() {
			await tick();
			return Promise.all([...fs].map(async ([path, b]) => ({ path, size: b.length, hash: await sha256Hex(b) })));
		},
		async readFile(path) {
			const b = fs.get(projectPath(path));
			if (!b) throw new Error(`reading ${path}: no such file`);
			return b;
		},
		async remove(path) {
			const p = projectPath(path);
			for (const k of [...fs.keys()]) if (within(k, p)) fs.delete(k);
			await tick();
		},
		async rename(from, to) {
			const a = projectPath(from), b = projectPath(to);
			for (const [k, v] of [...fs]) if (within(k, a)) { fs.delete(k); fs.set(b + k.slice(a.length), v); }
			await tick();
			if (b === ENTRY || a === ENTRY) slidesChanged();
		},
		async mkdir() {
			await tick();
		},
		async syncProject(files) {
			await tick();
			if (window.__mockSyncFail) throw new Error(window.__mockSyncFail);
			for (const p of files.keys()) { const r = reservedFolder(p); if (r) throw new Error(r); }
			const written: string[] = [], removed: string[] = [];
			for (const [p, b] of files) {
				const old = fs.get(p);
				if (!old || (await sha256Hex(old)) !== (await sha256Hex(b))) { fs.set(p, b); written.push(p); }
			}
			for (const p of [...fs.keys()]) if (!files.has(p) && !(IMAGE_FILES as readonly string[]).includes(p)) { fs.delete(p); removed.push(p); }
			const kept = new Map([...fs].filter(([p]) => !files.has(p)));
			if (up) slidesChanged();
			return { written, removed, kept };
		},
		onFileChange(cb) {
			changeSubs.add(cb);
			// The image's own files reach the page as changes, as the real guest's first sync does.
			at(4900, () => cb([...fs].filter(([p]) => (IMAGE_FILES as readonly string[]).includes(p)).map(([path, bytes]) => ({ path, bytes }))));
			return () => changeSubs.delete(cb);
		},
		async pollFiles() {},
		async openTerminal(): Promise<GuestTerminal> {
			let push: (b: Uint8Array) => void = () => {};
			let end: () => void = () => {};
			const enc = new TextEncoder();
			const output = new ReadableStream<Uint8Array>({ start(c) { push = (b) => c.enqueue(b); end = () => c.close(); } });
			let line = "";
			let finish: (v: unknown) => void = () => {};
			const ended = new Promise((r) => (finish = r));
			queueMicrotask(() => push(enc.encode("mock shell (no VM)\r\n/work # ")));
			return {
				output,
				async write(d) {
					for (const ch of typeof d === "string" ? d : new TextDecoder().decode(d)) {
						if (ch === "\r") {
							const cmd = line.trim();
							line = "";
							const out = cmd === "ls" ? [...new Set([...fs.keys()].map((p) => p.split("/")[0]))].join("  ") : cmd ? `mock: ${cmd}` : "";
							push(enc.encode(`\r\n${out ? `${out}\r\n` : ""}/work # `));
						} else if (ch === "\x7f") {
							if (line) { line = line.slice(0, -1); push(enc.encode("\b \b")); }
						} else {
							line += ch;
							push(enc.encode(ch));
						}
					}
				},
				resize() {},
				async close() { end(); finish({ type: "closed" }); },
				ended,
			};
		},
		async restartSlidev() {
			set("ready", "Slidev is restarting", undefined, true);
			await new Promise((r) => setTimeout(r, 800));
			set("ready", "Slidev dev server is ready");
		},
		async stop() {
			up = false;
			timers.forEach(clearTimeout);
			timers = [];
			set("idle", "Stopped");
		},
	};
}
