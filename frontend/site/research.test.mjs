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
