import { useState } from "react"
import AuthLayout, { AuthError } from "@/components/AuthLayout"
import { Button } from "@/components/ui/button"
import { apiErrorDetail } from "@/lib/api"
import { unlockWithPasskey } from "@/lib/passkeys"

/** Shown instead of the app when this device has the app lock on and was opened fresh or back from the background.
 *  Phones only show the fingerprint or face prompt after a tap, so it waits for Unlock. */
export default function LockScreen({ email, onUnlock, onSignOut }: { email: string; onUnlock: (token: string) => void; onSignOut: () => void }) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const unlock = async () => {
        setBusy(true)
        setError(null)
        try {
            onUnlock(await unlockWithPasskey())
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Unlock didn’t finish. Try again, or sign in with your password.")
        } finally {
            setBusy(false)
        }
    }

    return (
        <AuthLayout title="Quantara is locked" description={<>Signed in as {email}. Use this device’s fingerprint, face or screen lock to open it.</>}>
            <div className="space-y-3">
                {error && <AuthError>{error}</AuthError>}
                <Button className="w-full" onClick={() => void unlock()} disabled={busy} autoFocus>{busy ? "Unlocking…" : "Unlock"}</Button>
                <Button variant="ghost" className="w-full" onClick={onSignOut} disabled={busy}>Sign in with password instead</Button>
            </div>
        </AuthLayout>
    )
}
