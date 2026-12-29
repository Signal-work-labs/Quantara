import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import AuthLayout, { AuthError, AuthField } from "@/components/AuthLayout"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Textarea } from "@/components/ui/field"
import { useAuth } from "@/context/AuthContext"
import { api, apiErrorDetail } from "@/lib/api"

/** Public: anyone can ask to join. An admin approves it on /admin, which emails an invite link. */
export default function RequestAccess() {
    const [email, setEmail] = useState("")
    const [note, setNote] = useState("")
    const [sent, setSent] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const { user, logout } = useAuth()
    // arriving from the demo's "Sign up to try it": leave the demo, after the move (signing out first bounced to /login)
    useEffect(() => { if (user?.is_demo) logout() }, [user, logout])

    const submit = async (e: React.FormEvent) => {
        e.preventDefault()
        setBusy(true)
        setError(null)
        try {
            setSent((await api.post<{ detail: string }>("/auth/request-access", { email, note })).data.detail)
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't send that. Please try again.")
        } finally {
            setBusy(false)
        }
    }

    return (
        <AuthLayout title="Request access" description="Quantara is invite-only for now. Tell us who you are and we'll send you an invite link.">
            {sent ? (
                <div className="space-y-4">
                    <Notice tone="success" title="Request sent">{sent}</Notice>
                    <p className="text-center text-sm text-muted-foreground"><Link to="/login" className="text-primary hover:underline">Back to sign in</Link></p>
                </div>
            ) : (
                <form onSubmit={submit} className="space-y-4">
                    <AuthField id="email" name="email" label="Email" type="email" autoComplete="email" placeholder="you@example.com"
                        value={email} onChange={e => setEmail(e.target.value)} required />
                    <div className="space-y-1.5">
                        <label htmlFor="note" className="text-sm font-medium">What you'd like to use it for <span className="font-normal text-muted-foreground">(optional)</span></label>
                        <Textarea id="note" rows={3} maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
                    </div>
                    {error && <AuthError>{error}</AuthError>}
                    <Button type="submit" className="w-full" loading={busy}>Request access</Button>
                    <p className="text-center text-sm text-muted-foreground">
                        Already have an account? <Link to="/login" className="text-primary hover:underline">Sign in</Link>
                    </p>
                </form>
            )}
        </AuthLayout>
    )
}
