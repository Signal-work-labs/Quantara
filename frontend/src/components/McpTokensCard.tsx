import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import Panel from "@/components/Panel"
import PremiumNote from "@/components/PremiumNote"
import { useFeature } from "@/hooks/useUserProfile"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Field, Input } from "@/components/ui/field"
import api, { apiErrorDetail } from "@/lib/api"

interface ApiToken {
    id: number
    name: string
    prefix: string
    created_at: string
    last_used_at: string | null
    app?: boolean
}

const day = (iso: string) => new Date(iso + (iso.endsWith("Z") ? "" : "Z")).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })

/** Personal access tokens for Quantara's MCP server, so an AI assistant can read this account's data. */
export default function McpTokensCard() {
    const queryClient = useQueryClient()
    const { data } = useQuery({
        queryKey: ["mcp-tokens"],
        queryFn: async () => (await api.get<ApiToken[]>("/mcp/tokens")).data,
    })
    const tokens = Array.isArray(data) ? data : undefined  // partial payloads must not crash Settings
    const allowed = useFeature("mcp")
    const [adding, setAdding] = useState(false)
    const [name, setName] = useState("Claude")
    const [password, setPassword] = useState("")
    const [code, setCode] = useState("")
    const [created, setCreated] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const endpoint = `${window.location.origin}/api/v1/mcp`

    const refresh = () => queryClient.invalidateQueries({ queryKey: ["mcp-tokens"] })
    const create = async (e: React.FormEvent) => {
        e.preventDefault()
        setBusy(true)
        setError(null)
        try {
            const { data } = await api.post<ApiToken & { token: string }>("/mcp/tokens", { name, password, code })
            setCreated(data.token)
            setAdding(false)
            setPassword("")
            setCode("")
            await refresh()
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't create the token. Please try again.")
        } finally {
            setBusy(false)
        }
    }
    const remove = async (token: ApiToken) => {
        setBusy(true)
        setError(null)
        try {
            await api.delete(`/mcp/tokens/${token.id}`)
            await refresh()
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't delete the token.")
        } finally {
            setBusy(false)
        }
    }

    return (
        <Panel id="ai-assistants" title="AI assistants (MCP)"
            description="Let an AI assistant read your holdings and research. Read-only.">
            <div className="space-y-4 p-4 text-sm">
                {allowed === false && <PremiumNote what="Connecting AI assistants" />}
                {tokens && tokens.length > 0 && (
                    <ul className="divide-y divide-border">
                        {tokens.map(t => (
                            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                                <div>
                                    {t.name} {t.app
                                        ? <span className="text-xs text-muted-foreground">connected app</span>
                                        : <span className="font-mono text-xs text-muted-foreground">{t.prefix}…</span>}
                                    <span className="block text-xs text-muted-foreground">
                                        {t.app ? "Connected" : "Created"} {day(t.created_at)} · {t.last_used_at ? `last used ${day(t.last_used_at)}` : "never used"}
                                    </span>
                                </div>
                                <Button variant="outline" size="sm" disabled={busy} onClick={() => void remove(t)} aria-label={`${t.app ? "Disconnect" : "Delete"} ${t.name}`}>{t.app ? "Disconnect" : "Delete"}</Button>
                            </li>
                        ))}
                    </ul>
                )}
                {created && (
                    <Notice tone="success" title="Copy this token now" onDismiss={() => setCreated(null)}>
                        <p>It won't be shown again. Anyone with it can read your portfolio, so keep it private.</p>
                        <code className="mt-2 block break-all rounded bg-muted p-2 font-mono text-xs">{created}</code>
                        <p className="mt-2">Claude Code:</p>
                        <code className="mt-1 block break-all rounded bg-muted p-2 font-mono text-xs">
                            {`claude mcp add --transport http quantara ${endpoint} --header "Authorization: Bearer ${created}"`}
                        </code>
                        <Button size="xs" className="mt-2" onClick={() => void navigator.clipboard?.writeText(created)}>Copy token</Button>
                    </Notice>
                )}
                {allowed !== false && !adding && (tokens?.filter(t => !t.app).length ?? 0) < 5 && (
                    <Button size="sm" onClick={() => { setAdding(true); setCreated(null) }}>Create a token</Button>
                )}
                {adding && (
                    <form className="space-y-3" onSubmit={e => void create(e)}>
                        <Field label="Name">
                            <Input id="mcp-token-name" maxLength={60} value={name} onChange={e => setName(e.target.value)} required />
                        </Field>
                        <Field label="Current password">
                            <Input id="mcp-token-password" type="password" autoComplete="current-password" maxLength={128}
                                value={password} onChange={e => setPassword(e.target.value)} required />
                        </Field>
                        <Field label="Authenticator code (if two-factor login is on)">
                            <Input id="mcp-token-code" autoComplete="one-time-code" inputMode="numeric" maxLength={16}
                                value={code} onChange={e => setCode(e.target.value)} />
                        </Field>
                        <div className="flex flex-wrap gap-2">
                            <Button size="sm" type="submit" loading={busy}>Create</Button>
                            <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
                        </div>
                    </form>
                )}
                <p className="text-xs text-muted-foreground">
                    Server address: <span className="font-mono">{endpoint}</span>. On claude.ai or ChatGPT, add it as a custom
                    connector and sign in when asked: no token needed. Claude Code, Cursor and others can use a token instead.
                    Changing your password disconnects everything.
                </p>
                {error && <Notice tone="error">{error}</Notice>}
            </div>
        </Panel>
    )
}
