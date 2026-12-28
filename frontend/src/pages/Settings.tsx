import { useState, useEffect, useCallback } from "react"
import { useTheme } from "@/context/use-theme"
import apiClient, { apiErrorDetail } from "@/lib/api"
import EmailAlertsCard from "@/components/EmailAlertsCard"
import McpTokensCard from "@/components/McpTokensCard"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Field, Input } from "@/components/ui/field"
import { Segmented } from "@/components/ui/tabs"
import { Eye, EyeOff, Moon, Save, Sun, Trash2 } from "lucide-react"

interface Credentials { has_openai_key: boolean; openai_key_masked: string | null; sec_user_agent: string | null }
type Status = { kind: "idle" | "saving" } | { kind: "done" | "error"; text: string }

export default function Settings() {
    const { theme, setTheme } = useTheme()
    const [openaiKey, setOpenaiKey] = useState("")
    const [secUserAgent, setSecUserAgent] = useState("")
    const [hasServerKey, setHasServerKey] = useState(false)
    const [serverConfiguredKey, setServerConfiguredKey] = useState<string | null>(null)
    const [showKey, setShowKey] = useState(false)
    const [status, setStatus] = useState<Status>({ kind: "idle" })
    const [confirmRemove, setConfirmRemove] = useState(false)
    const [credsLoading, setCredsLoading] = useState(true)
    const [credsError, setCredsError] = useState(false)

    const fetchCredentials = useCallback(() => {
        apiClient.get<Credentials>("/users/credentials")
            .then(res => {
                if (res.data) {
                    setHasServerKey(res.data.has_openai_key)
                    setServerConfiguredKey(res.data.openai_key_masked)
                    setSecUserAgent(res.data.sec_user_agent ?? "")
                }
            })
            .catch(() => {
                setCredsError(true)
            })
            .finally(() => {
                setCredsLoading(false)
            })
    }, [])

    const retryCredentials = () => {
        setCredsLoading(true)
        setCredsError(false)
        fetchCredentials()
    }

    useEffect(() => {
        // Credentials live encrypted on the server; scrub copies older builds left in the browser.
        localStorage.removeItem("openai_api_key")
        localStorage.removeItem("sec_user_agent")
        fetchCredentials()
    }, [fetchCredentials])

    const handleSave = async () => {
        setStatus({ kind: "saving" })
        try {
            const payload: { openai_api_key?: string; sec_user_agent?: string } = {}
            if (openaiKey.trim()) payload.openai_api_key = openaiKey.trim()
            if (secUserAgent.trim()) payload.sec_user_agent = secUserAgent.trim()
            const res = await apiClient.put<Credentials>("/users/credentials", payload)
            setHasServerKey(res.data.has_openai_key)
            setServerConfiguredKey(res.data.openai_key_masked)
            setOpenaiKey("")
            setStatus({ kind: "done", text: "Saved." })
        } catch (err) {
            setStatus({ kind: "error", text: apiErrorDetail(err) ?? "Couldn't save. Please try again." })
        }
    }

    const handleRemove = async () => {
        setStatus({ kind: "saving" })
        try {
            await apiClient.put("/users/credentials", { openai_api_key: "", sec_user_agent: "" })
            setOpenaiKey("")
            setSecUserAgent("")
            setHasServerKey(false)
            setServerConfiguredKey(null)
            setConfirmRemove(false)
            setStatus({ kind: "done", text: "Your keys were removed." })
        } catch (err) {
            setStatus({ kind: "error", text: apiErrorDetail(err) ?? "Couldn't remove your keys. Please try again." })
        }
    }


    return (
        <div className="p-4 md:p-6 space-y-6 max-w-4xl mx-auto">
            <PageHeader info="Keys are stored encrypted on the server, never in your browser." title="Settings" description="How the app looks, where alerts go, and the keys it uses for AI answers and US filings." />

            <Panel id="theme" title="Theme">
                <div className="p-4">
                    <Segmented label="Theme" value={theme === "light" ? "light" : "dark"} onValueChange={setTheme}
                        items={([["dark", "Dark", Moon], ["light", "Light", Sun]] as const).map(([value, label, Icon]) => ({ value, label: <><Icon className="size-4" aria-hidden="true" />{label}</> }))} />
                </div>
            </Panel>

            <EmailAlertsCard />

            <McpTokensCard />

            <Panel id="keys" title="Keys" description="Stored encrypted on your server, never in the browser.">
                {credsLoading ? <PanelSkeleton rows={3} /> : credsError ? (
                    <div className="p-4"><Notice tone="error" onRetry={retryCredentials}>Couldn't load your saved keys.</Notice></div>
                ) : (
                <div className="p-4 space-y-5">
                    <div className="space-y-1.5">
                        <label htmlFor="openai-key" className="text-sm font-medium text-foreground">OpenAI API key
                            <span className="ml-1.5 font-normal text-muted-foreground">
                                {serverConfiguredKey ? <>· in use: <span className="font-mono">{serverConfiguredKey}</span></> : "· none saved; the server's key is used if it has one"}
                            </span>
                        </label>
                        <div className="relative">
                            <Input id="openai-key" type={showKey ? "text" : "password"} value={openaiKey} onChange={e => setOpenaiKey(e.target.value)}
                                autoComplete="off" placeholder={hasServerKey ? "Leave blank to keep the saved key" : "sk-proj-…"} className="pr-10 font-mono" />
                            <Button variant="ghost" size="icon-sm" className="absolute right-1 top-1/2 -translate-y-1/2" onClick={() => setShowKey(!showKey)} aria-label={showKey ? "Hide key" : "Show key"}>
                                {showKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                            </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">Used for research reports, chat and earnings-call summaries.</p>
                    </div>

                    <Field label="SEC contact" hint="for US filings" description="The SEC asks every automated request for a name and email. Only needed for US stocks.">
                        <Input id="sec-agent" type="text" value={secUserAgent} onChange={e => setSecUserAgent(e.target.value)} placeholder="Your name you@example.com" />
                    </Field>

                    {status.kind === "done" && <Notice tone="success">{status.text}</Notice>}
                    {status.kind === "error" && <Notice tone="error">{status.text}</Notice>}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border">
                        {confirmRemove ? (
                            <span className="flex items-center gap-2 text-sm">
                                Remove both saved keys?
                                <Button variant="outline" size="sm" className="text-q-risk-high" disabled={status.kind === "saving"} onClick={handleRemove}>Remove</Button>
                                <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>Cancel</Button>
                            </span>
                        ) : (
                            <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" disabled={!hasServerKey && !secUserAgent} onClick={() => setConfirmRemove(true)}>
                                <Trash2 className="size-4" /> Remove saved keys
                            </Button>
                        )}
                        <Button onClick={handleSave} disabled={status.kind === "saving"} className="gap-1.5">
                            <Save className="size-4" /> {status.kind === "saving" ? "Saving…" : "Save"}
                        </Button>
                    </div>
                </div>
                )}
            </Panel>
        </div>
    )
}
