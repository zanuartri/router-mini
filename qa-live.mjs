import { execFileSync } from "node:child_process";
import fs from "node:fs";
const browserExe = "C:/nvm4w/nodejs/node_modules/agent-browser/bin/agent-browser-win32-x64.exe";
const session = `live-audit-${process.pid}`;
const out = "C:/Users/zen/Desktop/workspace/design/router-mini/impl-qa/live";
fs.mkdirSync(out, { recursive: true });
const run = (args) => execFileSync(browserExe, ["--session", session, ...args], { encoding: "utf8", stdio: "pipe" });
try {
  run(["set", "viewport", "1280", "1000"]);
  run(["open", "http://127.0.0.1:20129/dashboard"]);
  if (run(["snapshot", "-i"]).includes("Sign in")) {
    run(["fill", 'input[type="password"]', "1234"]);
    run(["click", "button.primary"]);
    await new Promise(r => setTimeout(r, 2500));
    run(["open", "http://127.0.0.1:20129/dashboard"]);
  }
  const pages = [["Dashboard", "/dashboard", true], ["Playground", "/dashboard/playground", false], ["Providers", "/dashboard/providers", true], ["Usage", "/dashboard/usage", false], ["Combo", "/dashboard/combos", false], ["API-key", "/dashboard/keys", false]];
  for (const [name, route, dark] of pages) {
    for (const theme of dark ? ["Light", "Dark"] : ["Light"]) {
      run(["set", "media", theme.toLowerCase()]);
      run(["open", `http://127.0.0.1:20129${route}`]);
      await new Promise(r => setTimeout(r, 2500));
      const active = JSON.parse(JSON.parse(run(["eval", 'JSON.stringify(document.documentElement.dataset.theme)'])));
      if (active !== theme.toLowerCase()) run(["click", ".theme-launch"]);
      const compact = JSON.parse(JSON.parse(run(["eval", 'JSON.stringify(document.body.classList.contains("sidebar-compact"))'])));
      if (compact) run(["click", "#sidebar-toggle"]);
      await new Promise(r => setTimeout(r, 250));
      const file = `${name}-${theme}-1280.png`;
      run(["screenshot", `${out}/${file}`]);
      console.log(file);
    }
  }
} finally { try { run(["close"]); } catch {} }
