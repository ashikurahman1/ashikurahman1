// Builds the profile stat cards as static SVGs from the GitHub GraphQL API.
// Runs in GitHub Actions (see .github/workflows/profile-assets.yml), so the README
// never depends on a public stats server that can go down or hit its quota.
// Usage: GITHUB_TOKEN=... node scripts/stats.mjs <login> <outDir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const login = process.argv[2] ?? process.env.GITHUB_REPOSITORY_OWNER;
const outDir = process.argv[3] ?? "dist";
const token = process.env.GITHUB_TOKEN;
if (!login || !token) throw new Error("Need a login and GITHUB_TOKEN");

const theme = { bg: "#0a0a0f", border: "#2e2660", title: "#a995ff", accent: "#7c5cff", text: "#c9c9d6", muted: "#8d8d9e" };
const font = "'Segoe UI', Ubuntu, 'Helvetica Neue', Arial, sans-serif";

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "profile-stats" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

// ---------- data ----------
const userQ = `query($login:String!){ user(login:$login){
  followers{totalCount}
  pullRequests{totalCount}
  contributionsCollection{
    totalCommitContributions totalPullRequestContributions totalIssueContributions restrictedContributionsCount
    contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } }
  }
}}`;
const reposQ = `query($login:String!,$after:String){ user(login:$login){
  repositories(ownerAffiliations:OWNER, isFork:false, privacy:PUBLIC, first:100, after:$after){
    totalCount pageInfo{hasNextPage endCursor}
    nodes{ stargazerCount languages(first:10, orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name color } } } }
  }
}}`;

const { user } = await gql(userQ, { login });
const repos = [];
let after = null;
let repoCount = 0;
do {
  const { user: u } = await gql(reposQ, { login, after });
  repos.push(...u.repositories.nodes);
  repoCount = u.repositories.totalCount;
  after = u.repositories.pageInfo.hasNextPage ? u.repositories.pageInfo.endCursor : null;
} while (after);

const cc = user.contributionsCollection;
const days = cc.contributionCalendar.weeks.flatMap((w) => w.contributionDays);
const stars = repos.reduce((s, r) => s + r.stargazerCount, 0);

// streaks (a day with 0 today doesn't break the current streak yet)
let longest = 0, run = 0;
for (const d of days) { run = d.contributionCount > 0 ? run + 1 : 0; longest = Math.max(longest, run); }
let current = 0;
for (let i = days.length - 1; i >= 0; i--) {
  if (days[i].contributionCount > 0) current++;
  else if (i === days.length - 1) continue;
  else break;
}

// languages by code size across public repos
const langs = new Map();
for (const r of repos) for (const e of r.languages.edges) {
  const cur = langs.get(e.node.name) ?? { size: 0, color: e.node.color ?? theme.accent };
  cur.size += e.size;
  langs.set(e.node.name, cur);
}
const topLangs = [...langs.entries()].sort((a, b) => b[1].size - a[1].size).slice(0, 6);
const langTotal = topLangs.reduce((s, [, v]) => s + v.size, 0) || 1;

// ---------- svg helpers ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));
const card = (w, h, title, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${theme.bg}" stroke="${theme.border}"/>
<text x="24" y="38" fill="${theme.title}" font-family="${font}" font-size="18" font-weight="600">${esc(title)}</text>
${body}
</svg>`;

// ---------- stats card ----------
const rows = [
  ["Contributions (last year)", cc.contributionCalendar.totalContributions],
  ["Commits (last year)", cc.totalCommitContributions + cc.restrictedContributionsCount],
  ["Pull requests", user.pullRequests.totalCount],
  ["Public repos", repoCount],
  ["Stars earned", stars],
];
const statsBody = rows.map(([label, value], i) => {
  const y = 76 + i * 26;
  return `<circle cx="30" cy="${y - 5}" r="4" fill="${theme.accent}"/>
<text x="44" y="${y}" fill="${theme.text}" font-family="${font}" font-size="14">${esc(label)}</text>
<text x="300" y="${y}" fill="#ffffff" font-family="${font}" font-size="14" font-weight="600" text-anchor="end">${fmt(value)}</text>`;
}).join("\n");
const streakBody = [["Current streak", current], ["Longest streak", longest]].map(([label, v], i) => {
  const y = 92 + i * 62;
  return `<text x="400" y="${y}" fill="#ffffff" font-family="${font}" font-size="28" font-weight="700" text-anchor="middle">${v}</text>
<text x="400" y="${y + 20}" fill="${theme.muted}" font-family="${font}" font-size="12" text-anchor="middle">${esc(label)} (days)</text>`;
}).join("\n");
writeOut("stats.svg", card(495, 220, "GitHub stats", `${statsBody}
<line x1="330" y1="60" x2="330" y2="196" stroke="${theme.border}"/>
${streakBody}`));

// ---------- languages card ----------
let x = 24;
const bar = topLangs.map(([, v]) => {
  const w = Math.max(2, (v.size / langTotal) * 302);
  const r = `<rect x="${x.toFixed(1)}" y="56" width="${w.toFixed(1)}" height="10" fill="${v.color}"/>`;
  x += w;
  return r;
}).join("");
const list = topLangs.map(([name, v], i) => {
  const col = i % 2, row = Math.floor(i / 2);
  const lx = 24 + col * 160, ly = 100 + row * 30;
  return `<circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${v.color}"/>
<text x="${lx + 16}" y="${ly}" fill="${theme.text}" font-family="${font}" font-size="13">${esc(name)} <tspan fill="${theme.muted}">${((v.size / langTotal) * 100).toFixed(1)}%</tspan></text>`;
}).join("\n");
writeOut("top-langs.svg", card(350, 220, "Most used languages", `<clipPath id="r"><rect x="24" y="56" width="302" height="10" rx="5"/></clipPath><g clip-path="url(#r)">${bar}</g>
${list}`));

// ---------- activity graph (last 90 days) ----------
const recent = days.slice(-90);
const W = 900, H = 260, L = 48, R = 20, T = 60, B = 40;
const max = Math.max(1, ...recent.map((d) => d.contributionCount));
const px = (i) => L + (i / (recent.length - 1)) * (W - L - R);
const py = (v) => T + (1 - v / max) * (H - T - B);
const line = recent.map((d, i) => `${i ? "L" : "M"}${px(i).toFixed(1)},${py(d.contributionCount).toFixed(1)}`).join("");
const area = `${line}L${px(recent.length - 1).toFixed(1)},${H - B}L${L},${H - B}Z`;
const grid = [0, 0.5, 1].map((f) => {
  const v = Math.round(max * f), y = py(v);
  return `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="${theme.border}" stroke-dasharray="3 4"/>
<text x="${L - 8}" y="${y + 4}" fill="${theme.muted}" font-family="${font}" font-size="11" text-anchor="end">${v}</text>`;
}).join("\n");
const months = recent.map((d, i) => ({ d, i })).filter(({ d, i }) => i === 0 || d.date.endsWith("-01"));
const monthLabels = months.map(({ d, i }) => `<text x="${px(i)}" y="${H - 16}" fill="${theme.muted}" font-family="${font}" font-size="11">${new Date(d.date + "T00:00:00Z").toLocaleString("en", { month: "short", timeZone: "UTC" })}</text>`).join("\n");
const total90 = recent.reduce((s, d) => s + d.contributionCount, 0);
writeOut("activity.svg", card(W, H, `Contributions in the last 90 days: ${total90}`, `<defs><linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${theme.accent}" stop-opacity="0.45"/><stop offset="1" stop-color="${theme.accent}" stop-opacity="0"/></linearGradient></defs>
${grid}
<path d="${area}" fill="url(#g)"/>
<path d="${line}" fill="none" stroke="${theme.accent}" stroke-width="2" stroke-linejoin="round"/>
${monthLabels}`));

function writeOut(name, svg) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, name), svg);
  console.log(`wrote ${join(outDir, name)}`);
}
