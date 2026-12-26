import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import Panel from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/field"
import api, { apiErrorDetail } from "@/lib/api"
import { Switch } from "@/components/ui/switch"
import { useAuth } from "@/context/AuthContext"
import { addPasskey, passkeySupported, setAppLock } from "@/lib/passkeys"
import { fullDay } from "@/lib/format"

interface PasskeyStatus {
    available: boolean
    two_factor_enabled: boolean
    app_lock: boolean
    keys: { id: string; label: string; created_at: string }[]
}

export default function PasskeyCard() {
    const { data, refetch } = useQuery({
        queryKey: ["passkeys"],
        queryFn: async () => (await api.get<PasskeyStatus>("/auth/passkeys")).data,
        retry: false,
    })
    const [action, setAction] = useState<"add" | PasskeyStatus["keys"][number] | null>(null)
    const [label, setLabel] = useState("My device")
    const [password, setPassword] = useState("")
    const [code, setCode] = useState("")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    const [success, setSuccess] = useState("")
    const supported = passkeySupported()
    const { setSessionToken } = useAuth()

    async function toggleLock(on: boolean) {
        setBusy(true); setError(""); setSuccess("")
        try {
            setSessionToken(await setAppLock(on))
            setSuccess(on ? "This device now asks for its passkey whenever Quantara opens." : "App lock is off on this device.")
            await refetch()
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn’t change the app lock. Try again.")
        } finally {
            setBusy(false)
        }
    }

    if (!data?.available) return null

    const pick = (next: typeof action) => {
        setAction(next); setPassword(""); setCode(""); setError(""); setSuccess("")
    }

    async function submit(event: React.FormEvent) {
        event.preventDefault()
        if (!action || busy) return
        setBusy(true); setError(""); setSuccess("")
        try {
            if (action === "add") await addPasskey(password, code, label.trim() || "My device")
            else await api.post(`/auth/passkeys/${encodeURIComponent(action.id)}/delete`, { password, code, label: action.label })
            setSuccess(action === "add" ? "Passkey added." : "Passkey removed.")
            setAction(null)
            await refetch()
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Device verification did not finish. Try again with a new authenticator code.")
        } finally {
            setPassword(""); setCode(""); setBusy(false)
        }
    }

    return (
        <Panel id="device-passkeys" title="Device passkeys"
            description="Use your fingerprint, face or screen lock instead of an authenticator code. Quantara never receives biometric data.">
            <div className="space-y-4 p-4 text-sm">
                {!data.two_factor_enabled && <p>Turn on two-factor login first, then add a passkey here.</p>}
                {data.keys.length > 0 && (
                    <ul className="divide-y divide-border">
                        {data.keys.map(key => (
                            <li key={key.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                                <div>{key.label}<span className="block text-xs text-muted-foreground">Added {fullDay(key.created_at)}</span></div>
                                <Button variant="outline" size="sm" disabled={busy} onClick={() => pick(key)} aria-label={`Remove ${key.label}`}>Remove</Button>
                            </li>
                        ))}
                    </ul>
                )}
                {data.two_factor_enabled && supported && data.keys.length > 0 && (
                    <Switch checked={data.app_lock} onCheckedChange={on => void toggleLock(on)} disabled={busy}
                        label="Lock with passkey on open"
                        description="On this device: opening Quantara, or coming back after 5 minutes away, asks for your fingerprint, face or screen lock." />
                )}
                {data.two_factor_enabled && !action && supported && data.keys.length < 5 && (
                    <Button size="sm" onClick={() => pick("add")}>Add a passkey</Button>
                )}
                {!supported && <p className="text-muted-foreground">Passkey setup needs a supported browser and a configured device screen lock.</p>}
                {action && (
                    <form className="space-y-3" onSubmit={submit}>
                        <p>{action === "add" ? "Confirm your account before adding a device." : `Remove “${action.label}” from Quantara?`}</p>
                        {action === "add" && (
                            <Field label="Device name">
                                <Input id="passkey-label" maxLength={48} value={label} onChange={e => setLabel(e.target.value)} required />
                            </Field>
                        )}
                        <Field label="Current password">
                            <Input id="passkey-password" type="password" autoComplete="current-password" maxLength={128}
                                value={password} onChange={e => setPassword(e.target.value)} required />
                        </Field>
                        <Field label="Authenticator code">
                            <Input id="passkey-code" autoComplete="one-time-code" inputMode="numeric" maxLength={8}
                                value={code} onChange={e => setCode(e.target.value)} required />
                        </Field>
                        <div className="flex flex-wrap gap-2">
                            <Button size="sm" type="submit" disabled={busy}>{busy ? "Verifying…" : action === "add" ? "Verify and add" : "Verify and remove"}</Button>
                            <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => pick(null)}>Cancel</Button>
                        </div>
                    </form>
                )}
                {error && <p role="alert" className="text-destructive">{error}</p>}
                {success && <p role="status">{success}</p>}
            </div>
        </Panel>
    )
}
