// Builds the public pages (landing + Learn) into dist/ as plain HTML, so search engines read them without running
// the app. Everything else on the site stays behind sign-in. Run after `vite build`.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import ts from "typescript"
import { CALCULATOR_BASE, PUBLIC_CALCULATORS, publicFields, validatePublicInput } from "./calculator-content.mjs"
import { RESEARCH_BASE, RESEARCH_TOOLS, validateResearch } from "./research-content.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, "..", "dist")
const BRAND = "Quantara"
const PUBLIC_BRAND = "Quantara by Signalwork Labs"
const PUBLISHER = { "@type": "Organization", "@id": "https://signalworklabs.dev/#organization", name: "Signalwork Labs", url: "https://signalworklabs.dev/" }
const SHARE_IMAGE = "/site/media/quantara-share.jpg"
const SHARE_ALT = "Quantara by Signalwork Labs, with an illustrative monthly plan using fictional sample data."
// Matches the backend's INVITE_ONLY: while sign-up needs an invite, the pages offer sign-in instead of a dead "Start free"
const SIGNUP_OPEN = false
const JOIN = SIGNUP_OPEN
    ? { href: "/register", label: "Start free", note: "Free. Sign up with your email. No broker account needed." }
    : { href: "/login", label: "Sign in", note: "Early access: sign-up is by invitation for now. Got an invite? Open its link to join." }
// The site's own address comes from the build (release.sh passes the server's DOMAIN), so none is written in the repo.
// Without it, canonical links stay relative and there's no sitemap, which needs full addresses.
const origin = (process.env.PUBLIC_SITE_URL || "").replace(/\/$/, "")
if (origin) {
    const parsed = new URL(origin)
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.origin !== origin)
        throw new Error("PUBLIC_SITE_URL must be an HTTP(S) origin without credentials, path, query or fragment")
}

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

// All metadata is derived from the public page's existing copy. Only real Learn articles
// get Article markup; worksheets, hubs and the welcome page have no ratings, prices or claims.
function publicMetadata({ title, description, path, articleTitle }) {
    const url = origin + path
    const type = articleTitle ? "article" : "website"
    const sharing = [
        `<meta property="og:type" content="${type}">`,
        `<meta property="og:site_name" content="${PUBLIC_BRAND}">`,
        `<meta property="og:title" content="${esc(title)}">`,
        `<meta property="og:description" content="${esc(description)}">`,
        `<meta property="og:url" content="${esc(url)}">`,
    ]
    // Local builds intentionally stay relative and do not publish a sitemap or absolute social
    // metadata. Production builds receive PUBLIC_SITE_URL from the release configuration.
    if (!origin) return sharing.join("\n")
    sharing.push(
        `<meta property="og:image" content="${esc(origin + SHARE_IMAGE)}">`,
        '<meta property="og:image:type" content="image/jpeg">',
        '<meta property="og:image:width" content="1200">',
        '<meta property="og:image:height" content="630">',
        `<meta property="og:image:alt" content="${esc(SHARE_ALT)}">`,
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:title" content="${esc(title)}">`,
        `<meta name="twitter:description" content="${esc(description)}">`,
        `<meta name="twitter:image" content="${esc(origin + SHARE_IMAGE)}">`,
        `<meta name="twitter:image:alt" content="${esc(SHARE_ALT)}">`,
    )
    const site = {
        "@type": "WebSite", "@id": origin + "/#website", url: origin + "/welcome/",
        name: PUBLIC_BRAND, alternateName: BRAND, publisher: { "@id": PUBLISHER["@id"] }, inLanguage: "en",
    }
    const page = {
        "@type": "WebPage", "@id": url + "#webpage", url, name: title, description,
        isPartOf: { "@id": site["@id"] }, publisher: { "@id": PUBLISHER["@id"] }, inLanguage: "en",
    }
    const graph = [PUBLISHER, site, page]
    if (articleTitle) {
        const article = {
            "@type": "Article", "@id": url + "#article", headline: articleTitle, description,
            mainEntityOfPage: { "@id": page["@id"] }, publisher: { "@id": PUBLISHER["@id"] }, inLanguage: "en",
        }
        page.mainEntity = { "@id": article["@id"] }
        graph.push(article)
    }
    const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c")
    sharing.push(`<script type="application/ld+json">${json}</script>`)
    return sharing.join("\n")
}

function layout({ title, description, path, body, current, script = false, articleTitle }) {
    const url = origin + path
    const nav = (href, label) => `<a href="${href}"${current === href ? ' aria-current="page"' : ""}>${label}</a>`
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
${publicMetadata({ title, description, path, articleTitle })}
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#f3f4f7">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0f0f10">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="preload" href="/site/fonts/lato-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site/site.css">
</head>
<body${path === "/welcome/" ? ' class="home-page"' : ""}>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="wrap top-row">
    <a class="brand" href="/welcome/">${LOGO}<span>${BRAND}</span></a>
    <nav aria-label="Main">
      ${nav("/learn/", "Learn")}
      ${nav(CALCULATOR_BASE, "Calculators")}
      ${nav(RESEARCH_BASE, "Research tools")}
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
    <p><a href="/welcome/">Home</a> · <a href="/learn/">Learn</a> · <a href="${CALCULATOR_BASE}">Calculators</a> · <a href="${RESEARCH_BASE}">Research tools</a> · <a href="/learn/plans-and-access/">Plans and access</a> · <a href="/login">Sign in</a></p>
  </div>
</footer>
${script === "research" ? '<script type="module" src="/site/research-client.js"></script>' : script ? '<script type="module" src="/site/calculators-client.js"></script>' : ""}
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
    write(`learn/${p.slug}`, layout({ title: `${p.title} | ${BRAND}`, description: p.description, path: `/learn/${p.slug}/`, body, current: "/learn/", articleTitle: p.title }))
}

write("learn", layout({
    title: `Learn investing: guides and terms | ${PUBLIC_BRAND}`,
    description: "Short, plain-English guides to starting out in the Indian stock market, and the terms you'll meet on a stock page.",
    path: "/learn/", current: "/learn/",
    body: `<div class="wrap"><div class="intro"><h1>Learn investing</h1><p class="lede">Short guides in plain English. Each one takes a few minutes and ends with where to see the idea on real stocks.</p></div>\n${lists}\n</div>`,
}))

// Compile only the shared investment math for the standalone public tools. No auth,
// account hooks, tax models, network dependencies or React bundle are loaded.
mkdirSync(join(dist, "site"), { recursive: true })
const math = ts.transpileModule(readFileSync(join(here, "..", "src", "lib", "investment-calculators.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const mathPath = join(dist, "site", "investment-calculators.js")
writeFileSync(mathPath, math)
const { INVESTMENT_CALCULATORS } = await import(pathToFileURL(mathPath).href)
for (const asset of ["calculator-content.mjs", "calculators-client.mjs"]) copyFileSync(join(here, asset), join(dist, "site", asset.replace(/\.mjs$/, ".js")))
const calcCard = p => `<li><a class="card" href="${CALCULATOR_BASE}${p.id}/"><span class="card-title">${esc(p.title)}</span><span class="card-text">${esc(p.description)}</span></a></li>`
const calcList = `<ul class="cards">${PUBLIC_CALCULATORS.map(calcCard).join("")}</ul>`
const planCta = `<aside class="cta"><h2>Turn an estimate into your investment plan</h2><p>Sign in to work out your monthly investment amount, review your portfolio mix and track your goals privately. These calculator inputs stay here; nothing is saved or carried into your account automatically. Quantara does not place orders.</p><a class="btn" href="/plan">Sign in to plan your investments</a> <a class="btn btn-ghost" href="/learn/">Learn investing</a></aside>`
write(CALCULATOR_BASE, layout({
    title: "Free investment calculators for India | Quantara by Signalwork Labs",
    description: "Calculate SIP, lumpsum, CAGR, FD, SWP and retirement projections in rupees. Free tools with transparent formulas, no sign-in.",
    path: CALCULATOR_BASE, current: CALCULATOR_BASE,
    body: `<div class="wrap"><div class="intro"><h1>Investment calculators</h1><p class="lede">Explore six free calculators. Inputs stay in your browser; no account, data upload or API call is required. All projections are illustrative, not investment advice.</p></div>${calcList}${planCta}<section class="block"><h2>Prefer to learn the concepts first?</h2><p><a href="/learn/">Read our investing guides</a> and check the assumptions before using a result.</p></section></div>`,
}))
for (const p of PUBLIC_CALCULATORS) {
    const calc = INVESTMENT_CALCULATORS.find(c => c.id === p.id)
    if (!calc) throw new Error(`Missing calculator ${p.id}`)
    const fields = publicFields(calc, p)
    if (fields.length !== Object.keys(p.fields).length) throw new Error(`Unknown public field for ${p.id}`)
    const defaults = Object.fromEntries(fields.map(f => [f.key, f.initial]))
    if (validatePublicInput(p, fields, defaults)) throw new Error(`Invalid defaults for ${p.id}`)
    const rows = calc.compute(defaults)
    const inputs = fields.map(f => `<div><label for="calc-${f.key}">${esc(f.label)}</label><input id="calc-${f.key}" type="number" inputmode="${f.step === 1 ? "numeric" : "decimal"}" min="${f.min}" max="${f.max}" step="${f.step}" value="${f.initial}" autocomplete="off"></div>`).join("")
    const result = rows.map(r => `<div><dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd></div>`).join("")
    const body = `<div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="${CALCULATOR_BASE}">Calculators</a> / <span>${esc(p.title)}</span></nav>
    <div class="intro"><h1>${esc(p.title)}</h1><p class="lede">${esc(p.description)}</p></div>
    <div data-calculator="${p.id}">
      <div class="calc-grid">
        <section class="calc-panel" aria-labelledby="calc-inputs"><h2 id="calc-inputs">Your assumptions</h2><div class="calc-fields">${inputs}</div><button class="btn btn-ghost calc-reset" type="button" data-reset>Reset example</button></section>
        <section class="calc-panel" aria-labelledby="calc-summary"><h2 id="calc-summary">Estimated result</h2><dl class="calc-results" data-results aria-live="polite">${result}</dl><p class="calc-error" role="status" data-error hidden></p><p class="calc-note">Illustrative, not guaranteed. No values are sent to a server.</p></section>
      </div>
    </div>
    ${planCta}
    <noscript><p>The displayed figures are the default worked example. Enable JavaScript to edit assumptions and recalculate.</p></noscript>
    <article class="prose narrow"><h2>How the calculation works</h2><p>${esc(p.formula)}</p><h2>What the result means</h2><p>${esc(p.explanation)}</p><h2>Worked example</h2><p>${fields.map(f => `${esc(f.label)}: ${f.initial.toLocaleString("en-IN")}`).join("; ")}. Under those assumptions: ${rows.map(r => `${esc(r.label)}: ${esc(r.value)}`).join("; ")}.</p></article>
    <section class="block" aria-label="Other calculators"><h2>Other investment calculators</h2><ul class="cards">${PUBLIC_CALCULATORS.filter(q => q.id !== p.id).map(calcCard).join("")}</ul></section></div>`
    write(`${CALCULATOR_BASE}${p.id}`, layout({ title: `${p.title} India | Quantara by Signalwork Labs`, description: p.description, path: `${CALCULATOR_BASE}${p.id}/`, current: CALCULATOR_BASE, body, script: true }))
}

// Public research examples and worksheet inputs remain in the browser.
for (const asset of ["research-content.mjs", "research-client.mjs"]) copyFileSync(join(here, asset), join(dist, "site", asset.replace(/\.mjs$/, ".js")))
const researchCard = p => `<li><a class="card" href="${RESEARCH_BASE}${p.id}/"><span class="card-title">${esc(p.title)}</span><span class="card-text">${esc(p.description)}</span></a></li>`
const researchList = `<ul class="cards">${RESEARCH_TOOLS.map(researchCard).join("")}</ul>`
write(RESEARCH_BASE, layout({
    title: "Indian stock and fund research tools | Quantara by Signalwork Labs",
    description: "Free public stock research checklist, mutual fund comparison worksheet and portfolio allocation tool. Worked examples, clear formulas and source links.",
    path: RESEARCH_BASE, current: RESEARCH_BASE,
    body: `<div class="wrap"><div class="intro"><h1>Investment research tools</h1><p class="lede">Explore public tools to investigate companies, compare fund figures and understand an asset mix. The starting figures are fictional, and your inputs stay in your browser. Nothing here is a recommendation.</p></div>${researchList}${planCta}<section class="block"><h2>Estimate future values</h2><p><a href="${CALCULATOR_BASE}">Try the six investment calculators</a> for fixed-return scenarios.</p></section></div>`,
}))
for (const p of RESEARCH_TOOLS) {
    const defaults = Object.fromEntries(p.fields.map(f => [f.key, f.initial]))
    if (validateResearch(p, defaults)) throw new Error(`Invalid defaults for ${p.id}`)
    const rows = p.results(defaults)
    const inputs = p.fields.map(f => `<div><label for="research-${f.key}">${esc(f.label)}</label><input id="research-${f.key}" type="number" inputmode="${f.step === 1 ? "numeric" : "decimal"}" min="${f.min}" max="${f.max}" step="${f.step}" value="${f.initial}" autocomplete="off"></div>`).join("")
    const result = rows.map(r => `<div><dt>${esc(r.label)}</dt><dd>${esc(r.value)}${r.share === undefined ? "" : `<progress max="100" value="${r.share}" aria-label="${esc(r.label)} share"></progress>`}</dd></div>`).join("")
    const checklist = p.checklist.map((item,i) => `<li><label><input type="checkbox" data-research-check id="review-${i}"> <span>${esc(item)}</span></label></li>`).join("")
    const sources = p.sources.map(([label,url]) => `<li><a href="${esc(url)}">${esc(label)}</a></li>`).join("")
    const body = `<div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="${RESEARCH_BASE}">Research tools</a> / <span>${esc(p.title)}</span></nav>
    <div class="intro"><h1>${esc(p.title)}</h1><p class="lede">${esc(p.intro)}</p><span class="research-example">Fictional example · not live market data</span></div>
    <div data-research="${p.id}">
      <div class="calc-grid">
        <section class="calc-panel" aria-labelledby="research-inputs"><h2 id="research-inputs">Research inputs</h2><div class="calc-fields">${inputs}</div><button class="btn btn-ghost calc-reset" type="button" data-research-reset>Reset example and checklist</button></section>
        <section class="calc-panel" aria-labelledby="research-summary"><h2 id="research-summary">Calculated figures</h2><dl class="calc-results research-results" data-research-results aria-live="polite">${result}</dl><p class="calc-error" role="status" data-research-error hidden></p><p class="calc-note">No recommendation or rating. No inputs are transmitted or stored.</p></section>
      </div>
    </div>
    <noscript><p>The displayed figures are the fictional worked example. Enable JavaScript to change the inputs and calculate results.</p></noscript>
    <section class="calc-panel" aria-labelledby="review-heading"><h2 id="review-heading">What to review</h2><p data-check-progress role="status">0 of ${p.checklist.length} items marked reviewed</p><ul class="research-checklist">${checklist}</ul><p class="calc-note">Marking items shows only your review progress, not a measure of investment quality.</p></section>
    ${planCta}
    <article class="prose narrow"><h2>How the figures are calculated</h2><p>${esc(p.method)}</p><h2>What this does not tell you</h2><p>${esc(p.limits)}</p><h2>Worked example</h2><p>Fictional inputs: ${p.fields.map(f => `${esc(f.label)}: ${f.initial.toLocaleString("en-IN")}`).join("; ")}. Results: ${rows.map(r => `${esc(r.label)}: ${esc(r.value)}`).join("; ")}.</p><h2>Primary sources and further reading</h2><p>Use these official sources to verify real inputs and understand the concepts. The example numbers are invented, not drawn from these sources.</p><ul>${sources}</ul></article>
    <section class="block"><h2>Explore other research tools</h2><ul class="cards">${RESEARCH_TOOLS.filter(q => q.id !== p.id).map(researchCard).join("")}</ul></section></div>`
    write(`${RESEARCH_BASE}${p.id}`, layout({title: `${p.title} | Quantara by Signalwork Labs`, description:p.description, path:`${RESEARCH_BASE}${p.id}/`, current:RESEARCH_BASE, body, script:"research"}))
}

const home = readPage(join(here, "welcome.html"))
write("welcome", layout({ title: home.title, description: home.description, path: "/welcome/", body: home.body.replace("<!--join-->", `<a class="btn" href="${JOIN.href}">${JOIN.label}</a>` + (SIGNUP_OPEN ? "" : `<a class="btn btn-ghost" href="/request-access">Request access</a>`)).replace("<!--home-join-note-->", SIGNUP_OPEN ? "Free to sign up. No broker account needed." : "Early access by invitation. Request access and we'll email you an invite link.") }))

const urls = ["/welcome/", "/learn/", ...pages.map((p) => `/learn/${p.slug}/`), CALCULATOR_BASE, ...PUBLIC_CALCULATORS.map(p => `${CALCULATOR_BASE}${p.id}/`), RESEARCH_BASE, ...RESEARCH_TOOLS.map(p => `${RESEARCH_BASE}${p.id}/`)]
if (origin) {
    writeFileSync(join(dist, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${origin}${u}</loc></url>`).join("\n")}\n</urlset>\n`)
    writeFileSync(join(dist, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`)
}

mkdirSync(join(dist, "site", "fonts"), { recursive: true })
mkdirSync(join(dist, "site", "media"), { recursive: true })
copyFileSync(join(here, "site.css"), join(dist, "site", "site.css"))
// The tour (demo/tour.spec.ts) and the full walkthrough (demo/walkthrough.spec.ts) videos and their posters
for (const f of readdirSync(join(here, "media"))) copyFileSync(join(here, "media", f), join(dist, "site", "media", f))
const fonts = join(here, "..", "node_modules", "@fontsource")
for (const [from, to] of [["lato/files/lato-latin-400-normal.woff2", "lato-400.woff2"], ["lato/files/lato-latin-700-normal.woff2", "lato-700.woff2"], ["poppins/files/poppins-latin-600-normal.woff2", "poppins-600.woff2"]])
    copyFileSync(join(fonts, from), join(dist, "site", "fonts", to))
// Self-check: every link on a public page goes to another public page or to an app address that exists
const APP = new Set(["/login", "/register", "/request-access", "/plan"])
const built = new Set(urls)
for (const u of urls) {
    const html = readFileSync(join(dist, u, "index.html"), "utf8")
    for (const [, href] of html.matchAll(/href="(\/[^"#]*)"/g))
        if (!built.has(href) && !APP.has(href.split("?")[0]) && !/^\/(site|fonts)\/|^\/favicon\.svg$/.test(href)) throw new Error(`${u} links to ${href}, which isn't built`)
    if ((html.match(/<h1[ >]/g) || []).length !== 1) throw new Error(`${u} should have exactly one h1`)
}
console.log(`public pages: ${urls.length} written${origin ? ` for ${origin}` : " (no PUBLIC_SITE_URL: relative links, no sitemap)"}`)
