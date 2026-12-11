// 실제 느린 회선·느린 CPU 에서 데모를 재는 자동 검증.
// 헤드리스 크롬(DevTools 프로토콜)으로 회선 속도와 CPU 를 제한하고, 캐시를 끈 채 실제 파일을 내려받는다.
// 쓰는 법: node verify/run.mjs [데모 주소] [반복 횟수]
import { launch } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const BASE = process.argv[2] || "https://nate-fe.github.io/nate-news-steady-line/";
const N = Number(process.argv[3] || 3);
const NETS = {
  "느린 3G": { latency: 400, down: 400_000, up: 400_000 },   // 400kbps, 왕복 400ms
  "2G": { latency: 800, down: 150_000, up: 150_000 },        // 150kbps, 왕복 800ms
};
const CASES = [
  { net: "느린 3G", cpu: 4, scale: 1.5 },
  { net: "느린 3G", cpu: 4, scale: 2 },
  { net: "2G", cpu: 6, scale: 2 },
];
const sleep = ms => new Promise(r => setTimeout(r, ms));

const c = await launch(9335);
await c.send("Page.enable"); await c.send("Runtime.enable"); await c.send("Network.enable");
await c.send("Network.setCacheDisabled", { cacheDisabled: true });
await c.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });

const rows = [];
for (const cs of CASES) {
  const n = NETS[cs.net];
  await c.send("Network.emulateNetworkConditions", { offline: false, latency: n.latency, downloadThroughput: n.down / 8, uploadThroughput: n.up / 8 });
  await c.send("Emulation.setCPUThrottlingRate", { rate: cs.cpu });
  for (let i = 0; i < N; i++) {
    for (const mode of ["none", "reserve"]) {   // 번갈아 재서 회선 흔들림이 한쪽에 몰리지 않게
      const url = `${BASE}?mode=${mode}&scale=${cs.scale}&net=real&panel=0&read=1&v=${Date.now()}`;
      await c.send("Page.navigate", { url });
      let r = null;
      for (let t = 0; t < 120; t++) {
        await sleep(500);
        try { r = await c.evaluate("window.__steady && window.__steady.run && window.__steady.run.done ? 1 : 0"); } catch { r = 0; }
        if (r) break;
      }
      await sleep(1500);
      const m = await c.evaluate(`(() => {
        const R = window.__steady.run;
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        return { fcp: fcp ? Math.round(fcp.startTime) : null, done: +(R.doneAt + (R.t0 / 1000)).toFixed(2),
          cls: +R.cls.toFixed(3), px: R.px, fold: R.fold, clsFold: +R.clsFold.toFixed(3), lt: R.lt, ltMs: Math.round(R.ltMs),
          states: [...document.querySelectorAll('.slot')].map(s => s.dataset.state).join(','),
          folded: document.querySelectorAll('.slot.folded').length };
      })()`);
      if (mode === "reserve") {
        Object.assign(m, await c.evaluate(`(async () => {
          const s = ms => new Promise(r => setTimeout(r, ms));
          const a0 = window.__steady.anchor();
          window.__steady.undo(); await s(300);
          const a1 = window.__steady.anchor(), f1 = document.querySelectorAll('.slot.folded').length;
          window.__steady.refold(); await s(300);
          const a2 = window.__steady.anchor(), f2 = document.querySelectorAll('.slot.folded').length;
          return { undoMove: Math.round(Math.abs(a1 - a0)), afterUndoFolded: f1, refoldMove: Math.round(Math.abs(a2 - a0)), afterRefoldFolded: f2 };
        })()`));
      }
      const row = { ...cs, mode, run: i + 1, ...m };
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
}
c.close();
writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify({ base: BASE, measuredAt: new Date().toISOString(), viewport: "360x740 @2x mobile", rows }, null, 2));

const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) / 2)]; };
const fmt = (a, u = "") => `${med(a)}${u} (${Math.min(...a)}–${Math.max(...a)})`;
console.log("\n| 회선 | CPU | 글씨 | 방식 | 본문 첫 표시 FCP | 다 불러온 시각 | 불러오는 동안 CLS | 읽던 문단 밀림 | 접기 이동 | 되돌리기 이동 | 다시 접기 이동 | 긴 작업 |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const cs of CASES) for (const mode of ["none", "reserve"]) {
  const g = rows.filter(r => r.net === cs.net && r.scale === cs.scale && r.cpu === cs.cpu && r.mode === mode);
  const rv = mode === "reserve";
  console.log(`| ${cs.net} | ${cs.cpu}배 느리게 | ${cs.scale * 100}% | ${rv ? "자리 잡기" : "기존"} | ${fmt(g.map(r => r.fcp), "ms")} | ${fmt(g.map(r => r.done), "초")} | ${fmt(g.map(r => r.cls))} | ${fmt(g.map(r => r.px), "px")} | ${rv ? fmt(g.map(r => r.fold || 0), "px") : "-"} | ${rv ? fmt(g.map(r => r.undoMove), "px") : "-"} | ${rv ? fmt(g.map(r => r.refoldMove), "px") : "-"} | ${fmt(g.map(r => r.lt), "번")} |`);
}
process.exit(0);
