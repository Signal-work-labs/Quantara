import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { INVESTMENT_CALCULATORS } from "../dist/site/investment-calculators.js"
import { PUBLIC_CALCULATORS, CALCULATOR_BASE, publicFields, validatePublicInput } from "./calculator-content.mjs"

const byId = id => {
    const page = PUBLIC_CALCULATORS.find(p => p.id === id)
    const calc = INVESTMENT_CALCULATORS.find(c => c.id === id)
    return {page, calc, fields: publicFields(calc, page)}
}
const results = (id, values) => {
    const {page, calc, fields} = byId(id)
    assert.equal(validatePublicInput(page, fields, values), "")
    return calc.compute(values).map(row => row.value)
}
const invalid = (id, values) => {
    const {page, fields} = byId(id)
    assert.notEqual(validatePublicInput(page, fields, values), "")
}
test("independent worked examples and zero-rate cases", () => {
    assert.deepEqual(results("sip", {amount: 1000, rate: 0, years: 1}), ["₹12,000", "₹12,000", "₹0"])
    assert.deepEqual(results("sip", {amount: 1000, rate: 12, years: 1}), ["₹12,809", "₹12,000", "₹809"])
    assert.deepEqual(results("lumpsum", {amount: 100000, rate: 10, years: 2}), ["₹1,21,000", "₹1,00,000", "₹21,000"])
    assert.deepEqual(results("cagr", {start:100, end:121, years:2}), ["10.00%", "21.00%"])
    assert.deepEqual(results("cagr", {start:100, end:0, years:2}), ["-100.00%", "-100.00%"])
    assert.deepEqual(results("fd", {amount:100000, rate:8, years:1}), ["₹1,08,243", "₹8,243"])
    assert.deepEqual(results("swp", {corpus:12000, withdrawal:1000, rate:0, years:2}), ["₹0", "₹12,000", "1 years 0 months"])
    assert.deepEqual(results("retirement", {age:30, retireAge:60, lifeAge:85, expense:10000, inflation:0, preReturn:0, postReturn:0}), ["₹30,00,000", "₹8,333", "₹10,000"])
})
test("untrusted numeric bounds prevent loops, infinity and invalid scenarios", () => {
    invalid("swp", {corpus:10000, withdrawal:1, rate:0, years:1e12})
    invalid("swp", {corpus:10000, withdrawal:0, rate:0, years:1})
    invalid("sip", {amount:NaN, rate:0, years:2})
    invalid("sip", {amount:100, rate:0.000000001, years:2})
    invalid("fd", {amount:10, rate:Infinity, years:1})
    invalid("cagr", {start:0, end:100, years:2})
    invalid("cagr", {start:100, end:200, years:1.5})
    invalid("retirement", {age:60, retireAge:50, lifeAge:85, expense:100, inflation:0, preReturn:0, postReturn:0})
    for (const page of PUBLIC_CALCULATORS) {
        const {calc, fields} = byId(page.id)
        const values = Object.fromEntries(fields.map(f => [f.key, f.initial]))
        assert.equal(validatePublicInput(page, fields, values), "")
        assert.ok(calc.compute(values).every(r => !/(NaN|Infinity|∞)/u.test(r.value)))
    }
})
test("static public pages have unique metadata, readable examples, and an allowlisted model", () => {
    assert.deepEqual(PUBLIC_CALCULATORS.map(p => p.id), ["sip", "lumpsum", "cagr", "fd", "swp", "retirement"])
    assert.equal(byId("retirement").fields.some(f => f.key === "monthlyNow"), false)
    const canonical = new Set(), titles = new Set()
    for (const page of [{id:""}, ...PUBLIC_CALCULATORS]) {
        const path = CALCULATOR_BASE + (page.id ? page.id + "/" : "")
        const html = readFileSync(join("dist", path, "index.html"), "utf8")
        assert.equal((html.match(/<h1[ >]/g) || []).length, 1)
        const title = html.match(/<title>([^<]+)<\/title>/)[1]
        const url = html.match(/<link rel="canonical" href="([^"]+)"/)[1]
        assert.ok(url.endsWith(path))
        assert.ok(!titles.has(title) && !canonical.has(url))
        titles.add(title);canonical.add(url)
        assert.doesNotMatch(html, /noindex|\/assets\/|\/api\//)
        assert.match(html, /href="\/plan">Sign in to plan your investments<\/a>/)
        if (page.id) {
            assert.match(html, /Worked example/)
            assert.match(html, /How the calculation works/)
            assert.match(html, /src="\/site\/calculators-client.js"/)
            const sitemap = readFileSync("dist/sitemap.xml", "utf8")
            assert.ok(sitemap.includes(url))
        }
    }
    const builtModel = readFileSync("dist/site/investment-calculators.js", "utf8")
    assert.doesNotMatch(builtModel, /usePortfolios|income-tax|capital-gains|localStorage|fetch\(/)
})
