import { INVESTMENT_CALCULATORS } from "./investment-calculators.js"
import { PUBLIC_CALCULATORS, publicFields, validatePublicInput } from "./calculator-content.js"

const root = document.querySelector("[data-calculator]")
if (root) {
    const page = PUBLIC_CALCULATORS.find(p => p.id === root.dataset.calculator)
    const calculator = INVESTMENT_CALCULATORS.find(c => c.id === page?.id)
    if (!page || !calculator) throw new Error("Unknown public calculator")
    const fields = publicFields(calculator, page)
    const inputs = fields.map(f => document.getElementById(`calc-${f.key}`))
    const result = root.querySelector("[data-results]")
    const error = root.querySelector("[data-error]")
    function recalculate() {
        const values = Object.fromEntries(fields.map((f, i) => [f.key, inputs[i].valueAsNumber]))
        const issue = validatePublicInput(page, fields, values)
        const rows = issue ? null : calculator.compute(values)
        const invalid = !rows || rows.some(row => /(?:NaN|Infinity|∞)/u.test(row.value))
        result.hidden = invalid
        error.hidden = !invalid
        error.textContent = invalid ? issue || "This combination is outside the supported calculation range." : ""
        if (!invalid) {
            rows.forEach((row, index) => {
                const rowEl = result.children[index]
                rowEl.querySelector("dt").textContent = row.label
                rowEl.querySelector("dd").textContent = row.value
            })
        }
    }
    for (const input of inputs) input.addEventListener("input", recalculate)
    root.querySelector("[data-reset]").addEventListener("click", () => {
        fields.forEach((f, i) => { inputs[i].value = f.initial })
        recalculate()
    })
    recalculate()
}
