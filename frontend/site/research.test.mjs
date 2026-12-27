import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { RESEARCH_BASE, RESEARCH_TOOLS, validateResearch } from "./research-content.mjs"
const tool = id => RESEARCH_TOOLS.find(t => t.id === id)
const defaults = t => Object.fromEntries(t.fields.map(f => [f.key,f.initial]))
const outputs = (id, changes = {}) => {
    const t = tool(id), input = {...defaults(t), ...changes}
    assert.equal(validateResearch(t,input),"")
    return t.results(input).map(r=>r.value)
}
test("stock ratios match a hand-worked example and fail closed on negative denominators", () => {
    assert.deepEqual(outputs("stock-checklist"), ["25.00%","12.00%","0.50×","20.00×","1.17×"])
    assert.deepEqual(outputs("stock-checklist",{profit:-100,equity:-20}),["25.00%","-10.00%","Not meaningful","Not meaningful","Not meaningful"])
    assert.equal(outputs("stock-checklist",{operatingCash:-120}).at(-1),"-1.00×")
})
test("fund NAV comparison preserves signs and does not double-deduct TER", () => {
    const a = outputs("fund-comparison",{years:2,aStart:100,aEnd:121,bStart:100,bEnd:100})
    assert.deepEqual(a,["10.00%","0.00%","10.00 percentage points","-0.30 percentage points"])
    assert.equal(outputs("fund-comparison",{years:2,aStart:100,aEnd:81})[0],"-10.00%")
    assert.equal(outputs("fund-comparison",{years:2,aStart:100,aEnd:121,aTer:4})[0],"10.00%")
})
test("allocation totals, shares and empty portfolio", () => {
    assert.deepEqual(outputs("portfolio-diversification"),["₹10,00,000","60.00%","60.00%","25.00%","10.00%","5.00%","0.00%"])
    const t = tool("portfolio-diversification")
    const zero = Object.fromEntries(t.fields.map(f=>[f.key,0]))
    assert.deepEqual(outputs(t.id,zero),["₹0","No portfolio entered","—","—","—","—","—"])
    assert.equal(t.results(defaults(t)).slice(2).reduce((s,r)=>s+r.share,0),100)
})
test("reject invalid, oversized and non-finite fields; never rank or recommend assets", () => {
    for (const t of RESEARCH_TOOLS) {
        const v=defaults(t), f=t.fields[0]
        assert.equal(validateResearch(t,v),"")
        for (const n of [Infinity,NaN,f.max+1,f.min-1,f.min+0.001])
            assert.notEqual(validateResearch(t,{...v,[f.key]:n}),"")
    }
})
test("static research pages have exact canonical, sourced educational copy and sitemap entries", () => {
    const xml=readFileSync("dist/sitemap.xml","utf8")
    const seen=new Set()
    for (const t of [{id:""},...RESEARCH_TOOLS]) {
        const path=RESEARCH_BASE+(t.id?t.id+"/":"")
        const html=readFileSync(join("dist",path,"index.html"),"utf8")
        const canon=html.match(/<link rel="canonical" href="([^"]+)"/)[1]
        const title=html.match(/<title>([^<]+)<\/title>/)[1]
        assert.ok(canon.endsWith(path)&&xml.includes(canon)&&!seen.has(title));seen.add(title)
        assert.equal((html.match(/<h1[ >]/g)||[]).length,1)
        assert.doesNotMatch(html,/noindex|\/api\/|\/assets\//)
        assert.match(html,/href="\/plan">Sign in to plan your investments<\/a>/)
        if(t.id){
            assert.match(html,/Fictional example/)
            assert.match(html,/Primary sources and further reading/)
            assert.match(html,/src="\/site\/research-client.js"/)
            for(const [label] of t.sources) assert.ok(html.includes(label))
        }
    }
})

test("every canonical public page has truthful branded social and structured metadata", () => {
    const xml = readFileSync("dist/sitemap.xml", "utf8")
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => new URL(url))
    assert.equal(urls.length, 22)
    const origin = urls[0].origin
    const titles = new Set(), descriptions = new Set()
    const image = origin + "/site/media/quantara-share.jpg"
    for (const url of urls) {
        const path = url.pathname
        assert.match(path, /^\/(welcome\/|learn\/(?:[a-z0-9-]+\/)?|tools\/(?:calculators|research)\/(?:[a-z0-9-]+\/)?)$/)
        const html = readFileSync(join("dist", path, "index.html"), "utf8")
        const content = (kind, key) => html.match(new RegExp(`<meta ${kind}="${key}" content="([^"]+)"`))?.[1]
        const title = html.match(/<title>([^<]+)<\/title>/)[1]
        const description = content("name", "description")
        assert.equal(html.match(/<link rel="canonical" href="([^"]+)"/)[1], url.href)
        assert.equal((html.match(/<h1[ >]/g) || []).length, 1)
        assert.ok(!titles.has(title) && !descriptions.has(description) && description)
        titles.add(title); descriptions.add(description)
        assert.equal(content("property", "og:site_name"), "Quantara by Signalwork Labs")
        assert.equal(content("property", "og:url"), url.href)
        assert.equal(content("property", "og:title"), title)
        assert.equal(content("property", "og:description"), description)
        assert.equal(content("property", "og:image"), image)
        assert.equal(content("property", "og:image:type"), "image/jpeg")
        assert.equal(content("property", "og:image:width"), "1200")
        assert.equal(content("property", "og:image:height"), "630")
        assert.match(content("property", "og:image:alt"), /fictional sample data/)
        assert.equal(content("name", "twitter:card"), "summary_large_image")
        assert.equal(content("name", "twitter:image"), image)
        assert.equal(content("name", "twitter:title"), title)
        assert.equal(content("name", "twitter:description"), description)
        const json = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1])
        assert.equal(json["@context"], "https://schema.org")
        const graph = Object.fromEntries(json["@graph"].map(node => [node["@type"], node]))
        assert.equal(graph.Organization.name, "Signalwork Labs")
        assert.equal(graph.Organization.url, "https://signalworklabs.dev/")
        assert.equal(graph.WebSite.url, origin + "/welcome/")
        assert.equal(graph.WebSite.name, "Quantara by Signalwork Labs")
        assert.deepEqual(graph.WebPage.isPartOf, {"@id": graph.WebSite["@id"]})
        assert.equal(graph.WebPage.url, url.href)
        assert.deepEqual(graph.WebPage.publisher, {"@id": graph.Organization["@id"]})
        const article = path.startsWith("/learn/") && path !== "/learn/"
        assert.equal(!!graph.Article, article)
        assert.equal(content("property", "og:type"), article ? "article" : "website")
        if (article) {
            assert.equal(graph.Article.headline, graph.WebPage.name.replace(/ \| Quantara$/, ""))
            assert.deepEqual(graph.Article.mainEntityOfPage, {"@id": graph.WebPage["@id"]})
        }
        assert.doesNotMatch(JSON.stringify(json), /aggregateRating|reviewRating|priceCurrency|datePublished|dateModified|author|SoftwareApplication/)
        assert.doesNotMatch(html, /<meta[^>]*content="[^"]*noindex/i)
    }
    assert.match(readFileSync("dist/welcome/index.html", "utf8"), /<title>Quantara by Signalwork Labs/)
    const share = readFileSync("dist/site/media/quantara-share.jpg")
    assert.deepEqual(share.subarray(0,3), Buffer.from([0xff, 0xd8, 0xff]))
    assert.ok(share.length < 150_000)
    // The static publisher must never make the signed-in SPA an indexable page.
    const privateShell = readFileSync("dist/index.html", "utf8")
    assert.match(privateShell, /<meta name="robots" content="noindex"/)
    assert.doesNotMatch(privateShell, /application\/ld\+json|property="og:/)
})
