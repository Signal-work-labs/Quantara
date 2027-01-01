import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Download, Trash2 } from "lucide-react"
import Panel from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Notice } from "@/components/ui/feedback"
import { Field, Input } from "@/components/ui/field"
import api, { apiErrorDetail } from "@/lib/api"
import { useAuth } from "@/context/AuthContext"

export default function YourDataCard() {
    const { logout } = useAuth()
    const navigate = useNavigate()
    const [exporting, setExporting] = useState(false)
    const [confirming, setConfirming] = useState(false)
    const [password, setPassword] = useState("")
    const [understood, setUnderstood] = useState(false)
    const [deleting, setDeleting] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const handleExport = async () => {
        setExporting(true)
        setError(null)
        try {
            const { data } = await api.get("/users/me/export")
            const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }))
            const a = document.createElement("a")
            a.href = url
            a.download = "quantara-my-data.json"
            a.click()
            URL.revokeObjectURL(url)
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Could not export your data.")
        } finally {
            setExporting(false)
        }
    }

    const handleDelete = async (e: React.FormEvent) => {
        e.preventDefault()
        setDeleting(true)
        setError(null)
        try {
            await api.delete("/users/me", { data: { password } })
            logout()
            navigate("/login", { replace: true })
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Could not delete your account.")
            setDeleting(false)
        }
    }

    return (
        <Panel id="your-data" title="Your data" description={"Download, or permanently delete, everything stored about you."}>
            <div className="p-4 space-y-4">
                <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={handleExport} loading={exporting}>
                        {!exporting && <Download aria-hidden="true" />}Download my data
                    </Button>
                    {!confirming && (
                        <Button variant="outline" onClick={() => setConfirming(true)} className="border-q-risk-high/40 text-q-risk-high hover:bg-q-risk-high/10 hover:text-q-risk-high">
                            <Trash2 aria-hidden="true" />Delete account
                        </Button>
                    )}
                </div>

                {confirming && (
                    <form onSubmit={handleDelete} className="space-y-3 rounded-lg border border-q-risk-high/30 bg-q-risk-high/5 p-4">
                        <p className="text-sm text-foreground">
                            This permanently deletes your account, portfolios, watchlist, research journal, alerts and activity history. It cannot be undone.
                        </p>
                        <Field label="Confirm with your password" className="max-w-sm">
                            <Input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
                        </Field>
                        <Checkbox checked={understood} onCheckedChange={setUnderstood} label="I understand this cannot be undone" />
                        <div className="flex gap-2">
                            <Button type="submit" variant="destructive" disabled={!understood || !password} loading={deleting}>Permanently delete</Button>
                            <Button type="button" variant="ghost" onClick={() => { setConfirming(false); setPassword(""); setUnderstood(false) }}>
                                Cancel
                            </Button>
                        </div>
                    </form>
                )}
                {error && <Notice tone="error">{error}</Notice>}
            </div>
        </Panel>
    )
}
