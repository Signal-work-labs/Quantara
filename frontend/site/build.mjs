// Builds the public pages (landing + Learn) into dist/ as plain HTML, so search engines read them without running
// the app. Everything else on the site stays behind sign-in. Run after `vite build`.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, "..", "dist")
const BRAND = "Quantara"
// Matches the backend's INVITE_ONLY: while sign-up needs an invite, the pages offer sign-in instead of a dead "Start free"
const SIGNUP_OPEN = false
const JOIN = SIGNUP_OPEN
    ? { href: "/register", label: "Start free", note: "Free. Sign up with your email. No broker account needed." }
    : { href: "/login", label: "Sign in", note: "Early access: sign-up is by invitation for now. Got an invite? Open its link to join." }
// The site's own address comes from the build (release.sh passes the server's DOMAIN), so none is written in the repo.
// Without it, canonical links stay relative and there's no sitemap, which needs full addresses.
const origin = (process.env.PUBLIC_SITE_URL || "").replace(/\/$/, "")
if (origin && !/^https?:\/\/[^/]+$/.test(origin)) throw new Error(`PUBLIC_SITE_URL should be like https://example.com, got ${origin}`)

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** A page file starts with an HTML comment of `key: value` lines (title, description, section, order), then the body. */
function readPage(file) {
    const raw = readFileSync(file, "utf8")
    const m = raw.match(/^<!--([\s\S]*?)-->\s*/)
    if (!m) throw new Error(`${file}: missing the header comment`)
    const meta = Object.fromEntries(m[1].trim().split("\n").map((l) => {
        const i = l.indexOf(":")
        return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
    }))
    for (const k of ["title", "description", "section"]) if (!meta[k]) throw new Error(`${file}: no ${k}`)
    return { ...meta, order: Number(meta.order ?? 99), body: raw.slice(m[0].length) }
}

const LOGO = `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>`

function layout({ title, description, path, body, current }) {
    const url = origin + path
    const nav = (href, label) => `<a href="${href}"${current === href ? ' aria-current="page"' : ""}>${label}</a>`
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${BRAND}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#f3f4f7">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0f0f10">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="preload" href="/site/fonts/lato-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="wrap top-row">
    <a class="brand" href="/welcome/">${LOGO}<span>${BRAND}</span></a>
    <nav aria-label="Main">
      ${nav("/learn/", "Learn")}
      ${SIGNUP_OPEN ? '<a href="/login">Sign in</a>' : ""}
      <a class="btn btn-sm" href="${JOIN.href}">${JOIN.label}</a>
    </nav>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap">
    <p><strong>${BRAND}</strong> is for learning and research. Nothing here is investment advice or a recommendation to buy or sell. Market data may be delayed. Past returns don't predict future ones.</p>
    <p><a href="/welcome/">Home</a> · <a href="/learn/">Learn</a> · <a href="/login">Sign in</a></p>
  </div>
</footer>
</body>
</html>
`
}

function write(path, html) {
    const out = join(dist, path, "index.html")
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, html)
}

const pages = readdirSync(join(here, "pages")).filter((f) => f.endsWith(".html"))
    .map((f) => ({ slug: f.replace(/\.html$/, ""), ...readPage(join(here, "pages", f)) }))
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
const SECTIONS = { guide: "Start here", glossary: "Words you'll see" }
for (const p of pages) if (!SECTIONS[p.section]) throw new Error(`${p.slug}: unknown section ${p.section}`)

const card = (p) => `<li><a class="card" href="/learn/${p.slug}/"><span class="card-title">${esc(p.short ?? p.title)}</span><span class="card-text">${esc(p.description)}</span></a></li>`
const lists = Object.entries(SECTIONS).map(([key, label]) =>
    `<section class="block"><h2>${label}</h2><ul class="cards">${pages.filter((p) => p.section === key).map(card).join("")}</ul></section>`).join("\n")

const cta = `<aside class="cta"><h2>See it on real stocks</h2><p>Every number on a ${BRAND} stock page comes with a line on what it means. ${JOIN.note}</p><a class="btn" href="${JOIN.href}">${JOIN.label}</a></aside>`

for (const p of pages) {
    const related = pages.filter((q) => q.section === p.section && q.slug !== p.slug).slice(0, 3)
    const body = `<div class="wrap narrow">
<nav class="crumbs" aria-label="Breadcrumb"><a href="/learn/">Learn</a> <span aria-hidden="true">/</span> <span>${SECTIONS[p.section]}</span></nav>
<article class="prose">
<h1>${esc(p.title)}</h1>
<p class="lede">${esc(p.description)}</p>
${p.body}
</article>
${cta}
${related.length ? `<section class="block"><h2>Read next</h2><ul class="cards">${related.map(card).join("")}</ul></section>` : ""}
</div>`
    write(`learn/${p.slug}`, layout({ title: `${p.title} | ${BRAND}`, description: p.description, path: `/learn/${p.slug}/`, body, current: "/learn/" }))
}

write("learn", layout({
    title: `Learn investing: guides and terms for beginners | ${BRAND}`,
    description: "Short, plain-English guides to starting out in the Indian stock market, and the terms you'll meet on a stock page.",
    path: "/learn/", current: "/learn/",
    body: `<div class="wrap"><div class="intro"><h1>Learn investing</h1><p class="lede">Short guides in plain English. Each one takes a few minutes and ends with where to see the idea on real stocks.</p></div>\n${lists}\n</div>`,
}))

const home = readPage(join(here, "welcome.html"))
write("welcome", layout({ title: home.title, description: home.description, path: "/welcome/", body: home.body.replace("<!--learn-->", lists).replace("<!--join-->", `<a class="btn" href="${JOIN.href}">${JOIN.label}</a>`).replace("<!--join-note-->", JOIN.note) }))

const urls = ["/welcome/", "/learn/", ...pages.map((p) => `/learn/${p.slug}/`)]
if (origin) {
    writeFileSync(join(dist, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${origin}${u}</loc></url>`).join("\n")}\n</urlset>\n`)
    writeFileSync(join(dist, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`)
}

mkdirSync(join(dist, "site", "fonts"), { recursive: true })
mkdirSync(join(dist, "site", "media"), { recursive: true })
copyFileSync(join(here, "site.css"), join(dist, "site", "site.css"))
// The walkthrough video and its poster, recorded on sample data by demo/tour.spec.ts
for (const f of readdirSync(join(here, "media"))) copyFileSync(join(here, "media", f), join(dist, "site", "media", f))
const fonts = join(here, "..", "node_modules", "@fontsource")
for (const [from, to] of [["lato/files/lato-latin-400-normal.woff2", "lato-400.woff2"], ["lato/files/lato-latin-700-normal.woff2", "lato-700.woff2"], ["poppins/files/poppins-latin-600-normal.woff2", "poppins-600.woff2"]])
    copyFileSync(join(fonts, from), join(dist, "site", "fonts", to))
// Self-check: every link on a public page goes to another public page or to an app address that exists
const APP = new Set(["/login", "/register"])
const built = new Set(urls)
for (const u of urls) {
    const html = readFileSync(join(dist, u, "index.html"), "utf8")
    for (const [, href] of html.matchAll(/href="(\/[^"#]*)"/g))
        if (!built.has(href) && !APP.has(href) && !/^\/(site|fonts)\/|^\/favicon\.svg$/.test(href)) throw new Error(`${u} links to ${href}, which isn't built`)
    if ((html.match(/<h1[ >]/g) || []).length !== 1) throw new Error(`${u} should have exactly one h1`)
}
console.log(`public pages: ${urls.length} written${origin ? ` for ${origin}` : " (no PUBLIC_SITE_URL: relative links, no sitemap)"}`)
