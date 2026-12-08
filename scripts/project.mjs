#!/usr/bin/env node
/**
 * Small CLI for onboarding apps to BeeLogs.
 *
 *   node scripts/project.mjs list
 *   node scripts/project.mjs create <name> [platform]     # prints DSN + setup snippet
 *   node scripts/project.mjs snippet <name> <platform>    # browser|react|nextjs|node|python|cloudflare|otlp
 *   node scripts/project.mjs limits <name> --rate 1000 --items 200000 --mb 256
 *   node scripts/project.mjs delete <name>                # deletes the project and ALL its data
 *
 * Token: $BEELOGS_TOKEN or ~/.config/beelogs/admin-token. URL: $BEELOGS_URL (default https://logs.beenex.company).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BASE = (process.env.BEELOGS_URL ?? "https://logs.beenex.company").replace(/\/$/, "");
const TOKEN = (process.env.BEELOGS_TOKEN ?? readFileSync(join(homedir(), ".config/beelogs/admin-token"), "utf8")).trim();
const [cmd, name, ...rest] = process.argv.slice(2);

async function api(path, init = {}) {
  const r = await fetch(`${BASE}/api/v1${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error(`error ${r.status}: ${body.error ?? JSON.stringify(body)}`);
    process.exit(1);
  }
  return body;
}

function printSnippet(project, platform) {
  const s = project.snippets.find((x) => x.id === platform) ?? project.snippets.find((x) => x.id === "node");
  console.log(`\n# ${s.label}\n${s.install}\n\n${s.code}\n`);
}

const opt = (f) => (rest.includes(f) ? Number(rest[rest.indexOf(f) + 1]) : undefined);

switch (cmd) {
  case "list": {
    const { projects } = await api("/projects");
    for (const p of projects) console.log(`${String(p.id).padEnd(4)} ${p.name.padEnd(28)} ${p.dsn}`);
    break;
  }
  case "create": {
    if (!name) throw new Error("usage: create <name> [platform]");
    const platform = rest[0] ?? "node";
    const { project } = await api("/projects", { method: "POST", body: JSON.stringify({ name, platform }) });
    console.log(`created ${project.name} (id ${project.id})\nDSN: ${project.dsn}`);
    printSnippet(project, platform);
    break;
  }
  case "snippet": {
    const { project } = await api(`/projects/${encodeURIComponent(name)}`);
    console.log(`DSN: ${project.dsn}`);
    printSnippet(project, rest[0] ?? project.platform ?? "node");
    break;
  }
  case "limits": {
    const body = {};
    if (opt("--rate")) body.rateLimitPerMin = opt("--rate");
    if (opt("--items")) body.dailyQuotaItems = opt("--items");
    if (opt("--mb")) body.dailyQuotaBytes = opt("--mb") * 1024 * 1024;
    const { project } = await api(`/projects/${encodeURIComponent(name)}`, { method: "PATCH", body: JSON.stringify(body) });
    console.log(JSON.stringify(project.limits));
    break;
  }
  case "delete": {
    await api(`/projects/${encodeURIComponent(name)}`, { method: "DELETE" });
    console.log(`deleted ${name}`);
    break;
  }
  default:
    console.log(readFileSync(new URL(import.meta.url)).toString().split("\n").slice(2, 12).join("\n"));
}
