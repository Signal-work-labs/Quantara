import { useState } from "react"
import { FileUp } from "lucide-react"
import Panel from "@/components/Panel"
import { Notice } from "@/components/ui/feedback"
import { lakhs, useReadPolicy, type PolicyRead } from "@/hooks/useProtection"

const TYPE = { term_life: "Term life", health: "Health", critical_illness: "Critical illness", personal_accident: "Accident & disability", savings_or_ulip: "Savings plan or ULIP", other: "Other" } as const
const MAX_MB = 10

function List({ title, items, tone }: { title: string; items: string[]; tone?: "bad" }) {
    if (!items.length) return null
    return (
        <div>
            <p className={tone === "bad" ? "text-sm font-medium text-q-risk-high" : "text-sm font-medium text-foreground"}>{title}</p>
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">{items.map(i => <li key={i}>{i}</li>)}</ul>
        </div>
    )
}

function Terms({ r }: { r: PolicyRead }) {
    const t = r.terms
    if (!t.is_insurance_policy) return <Notice tone="error" className="mx-4 mb-4">That doesn't look like an insurance policy or schedule.</Notice>
    const facts = [["Type", TYPE[t.policy_type]], ["Insurer", t.insurer], ["Cover", t.sum_assured != null ? lakhs(t.sum_assured) : null],
        ["Premium a year", t.annual_premium != null ? lakhs(t.annual_premium) : null], ["Term", t.policy_term_years != null ? `${t.policy_term_years} years` : null]]
        .filter((x): x is [string, string] => !!x[1])
    return (
        <div className="space-y-4 px-4 pb-4" aria-live="polite">
            <div>
                <p className="text-base font-semibold text-foreground">{t.policy_name ?? "Your policy"}</p>
                <dl className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm">{facts.map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="tabular-nums text-foreground">{v}</dd></div>)}</dl>
            </div>
            {r.fit && <p className="rounded-lg bg-muted/40 p-3 text-sm text-foreground">{r.fit.summary}</p>}
            <p className="text-sm text-foreground">{t.plain_summary}</p>
            <List title="Red flags" items={t.red_flags} tone="bad" />
            <List title="What it pays for" items={t.key_benefits} />
            <List title="Not covered" items={t.exclusions} />
            <List title="Waiting periods" items={t.waiting_periods} />
            <List title="Limits, co-pays and deductibles" items={t.sub_limits} />
        </div>
    )
}

/** Upload a policy PDF: the AI reads its key terms; how much of your gap it closes is worked out from your plan. */
export default function PolicyCheck() {
    const run = useReadPolicy()
    const [tooBig, setTooBig] = useState(false)
    const pick = (f: File | undefined) => {
        if (!f) return
        setTooBig(f.size > MAX_MB * 1024 * 1024)
        if (f.size <= MAX_MB * 1024 * 1024) run.mutate(f)
    }
    return (
        <Panel id="policy-check" info="AI reads the document for its sum assured, premium, benefits, exclusions, waiting periods and sub-limits, then measures it against your gap. Check anything important against the policy wording." title="Policy check" description="Upload a policy document or schedule (PDF, up to 10 MB). It's sent to OpenAI to read, not stored by Quantara.">
            <div className="px-4 pb-4">
                <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border p-6 text-center text-sm transition-colors hover:border-primary/50 hover:bg-muted/40 focus-within:ring-2 focus-within:ring-ring">
                    <FileUp className="size-6 text-muted-foreground" aria-hidden="true" />
                    <span className="font-medium text-foreground">{run.isPending ? "Reading the policy…" : "Choose a PDF"}</span>
                    <span className="text-xs text-muted-foreground">Key terms, exclusions, waiting periods, limits and clauses that often cause rejected claims</span>
                    <input type="file" accept="application/pdf" className="sr-only" disabled={run.isPending} aria-label="Policy PDF"
                        onChange={e => { pick(e.target.files?.[0]); e.target.value = "" }} />
                </label>
            </div>
            {tooBig && <Notice tone="error" className="mx-4 mb-4">That file is over {MAX_MB} MB.</Notice>}
            {run.isError && <Notice tone="error" className="mx-4 mb-4">Couldn't read that file. Check it's a PDF under {MAX_MB} MB and try again.</Notice>}
            {run.data && <Terms r={run.data} />}
        </Panel>
    )
}
