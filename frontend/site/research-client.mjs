import { RESEARCH_TOOLS, validateResearch } from "./research-content.js"

const root = document.querySelector("[data-research]")
if (root) {
    const tool = RESEARCH_TOOLS.find(t => t.id === root.dataset.research)
    if (!tool) throw new Error("Unknown research tool")
    const fields = tool.fields
    const inputs = fields.map(f => document.getElementById(`research-${f.key}`))
    const rows = root.querySelector("[data-research-results]")
    const error = root.querySelector("[data-research-error]")
    const checks = [...document.querySelectorAll("[data-research-check]")]
    const progress = document.querySelector("[data-check-progress]")
    function updateChecklist() {
        progress.textContent = `${checks.filter(c => c.checked).length} of ${checks.length} items marked reviewed`
    }
    function recalculate() {
        const values = Object.fromEntries(fields.map((f,i)=>[f.key,inputs[i].valueAsNumber]))
        const issue = validateResearch(tool,values)
        error.hidden = !issue
        error.textContent = issue
        rows.hidden = Boolean(issue)
        if (issue) return
        const result = tool.results(values)
        result.forEach((r,i) => {
            const el = rows.children[i]
            el.querySelector("dt").textContent = r.label
            el.querySelector("dd").textContent = r.value
            const bar = el.querySelector("progress")
            if (bar) bar.value = r.share
        })
    }
    for (const input of inputs) input.addEventListener("input",recalculate)
    for (const check of checks) check.addEventListener("change",updateChecklist)
    root.querySelector("[data-research-reset]").addEventListener("click", () => {
        fields.forEach((f,i) => { inputs[i].value = f.initial })
        checks.forEach(check => { check.checked = false })
        recalculate();updateChecklist()
    })
    recalculate();updateChecklist()
}
