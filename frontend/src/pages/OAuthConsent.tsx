import { useState } from "react"
import { useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import PageHeader from "@/components/PageHeader"
import Panel from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import api, { apiErrorDetail } from "@/lib/api"

interface ConsentRequest { app: string; redirect_host: string }

/** An app (claude.ai, ChatGPT…) asks to read this account through the MCP server; the user allows or declines. */
export default function OAuthConsent() {
    const [params] = useSearchParams()
    const id = params.get("request") ?? ""
    const { data, isLoading, error } = useQuery({
        queryKey: ["oauth-request", id],
        queryFn: async () => (await api.get<ConsentRequest>(`/oauth/requests/${encodeURIComponent(id)}`)).data,
        enabled: !!id,
        retry: false,
    })
    const [busy, setBusy] = useState(false)
    const [answerError, setAnswerError] = useState<string | null>(null)

    const answer = async (approve: boolean) => {
        setBusy(true)
        setAnswerError(null)
        try {
            const { data: result } = await api.post<{ redirect: string }>(`/oauth/requests/${encodeURIComponent(id)}`, { approve })
            window.location.assign(result.redirect)
        } catch (err) {
            setAnswerError(apiErrorDetail(err) ?? "Something went wrong. Start again from the app.")
            setBusy(false)
        }
    }

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-xl mx-auto">
            <PageHeader title="Connect an app" description="An AI assistant wants to read your Quantara data." />
            {!id && <Notice tone="error">This link has no sign-in request. Start again from the app.</Notice>}
            {isLoading && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
            {error && <Notice tone="error">{apiErrorDetail(error) ?? "This sign-in request isn't valid."}</Notice>}
            {data && (
                <Panel id="oauth-consent" title={`Allow ${data.app} to read your account?`}>
                    <div className="space-y-4 p-4 text-sm">
                        <p>It will be able to see:</p>
                        <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                            <li>your portfolios, holdings and watchlist, with their values</li>
                            <li>your monthly plan, goals and insurance cover</li>
                            <li>stock research, verdicts and screens</li>
                        </ul>
                        <p>It can't change anything, place orders or see your password.</p>
                        <p className="text-muted-foreground">
                            You'll go back to <span className="font-mono text-foreground">{data.redirect_host}</span>. Only allow it if you just
                            started this from that app. You can disconnect it any time in Settings, AI assistants.
                        </p>
                        {answerError && <Notice tone="error">{answerError}</Notice>}
                        <div className="flex flex-wrap gap-2">
                            <Button onClick={() => void answer(true)} loading={busy}>Allow</Button>
                            <Button variant="outline" onClick={() => void answer(false)} disabled={busy}>Decline</Button>
                        </div>
                    </div>
                </Panel>
            )}
        </div>
    )
}
