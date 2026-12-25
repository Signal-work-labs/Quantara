import { useEffect, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import AuthLayout, { AuthError, AuthField } from "@/components/AuthLayout"
import { Button } from "@/components/ui/button"
import { api, apiErrorDetail, refreshAccessToken } from "@/lib/api"
import { passkeySupported, signInWithPasskey } from "@/lib/passkeys"
import { useAuth } from "@/context/AuthContext"
import type { User } from "@/types"

// Why Google sign-in came back without a session (the server's ?google= value)
const GOOGLE_ERRORS: Record<string, string> = {
    not_allowed: "This Google account doesn't have access to Quantara.",
    two_factor: "This account uses two-factor login. Sign in with your password and code instead.",
    expired: "That Google sign-in expired. Try again.",
    cancelled: "Google sign-in was cancelled.",
    unavailable: "Google sign-in isn't set up on this server.",
    failed: "Google sign-in didn't finish. Try again.",
}

export default function Login() {
    const { login } = useAuth()
    const [params, setParams] = useSearchParams()
    const google = params.get("google")  // set when Google sign-in sends the browser back here
    const [email, setEmail] = useState("")
    const [password, setPassword] = useState("")
    // Shown once the server says this account needs a two-factor code
    const [needsCode, setNeedsCode] = useState(false)
    const [totpCode, setTotpCode] = useState("")
    const [isLoading, setIsLoading] = useState(google === "done")
    const [error, setError] = useState<string | null>(
        google && google !== "done" ? GOOGLE_ERRORS[google] ?? GOOGLE_ERRORS.failed : null)
    const [googleEnabled, setGoogleEnabled] = useState(false)

    const completeSignIn = async (token: string) => {
        const { data: profile } = await api.get<User & { id: number }>("/users/me", {
            headers: { Authorization: `Bearer ${token}` },
        })
        login(token, { ...profile, id: String(profile.id) })
    }

    useEffect(() => {
        api.get<{ enabled: boolean }>("/auth/google/enabled").then(r => setGoogleEnabled(r.data.enabled)).catch(() => {})
    }, [])

    useEffect(() => {
        if (!google) return
        setParams({}, { replace: true })
        if (google !== "done") return
        // The server set the session cookie on the way back; trade it for an access token
        refreshAccessToken().then(completeSignIn)
            .catch(() => setError(GOOGLE_ERRORS.failed))
            .finally(() => setIsLoading(false))
    }, [])  // eslint-disable-line react-hooks/exhaustive-deps -- once, on arrival

    const signInWithDevice = async () => {
        setIsLoading(true)
        setError(null)
        try {
            await completeSignIn(await signInWithPasskey(email, password))
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Passkey sign-in didn’t finish. Try again or use your authenticator code.")
        } finally {
            setIsLoading(false)
        }
    }

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault()
        setIsLoading(true)
        setError(null)

        try {
            const { data } = await api.post<{ access_token: string }>("/auth/login", {
                email,
                password,
                ...(needsCode ? { totp_code: totpCode } : {}),
            })

            await completeSignIn(data.access_token)
        } catch (err) {
            if (apiErrorDetail(err) === "two_factor_required") {
                setNeedsCode(true)
                return
            }
            setError(apiErrorDetail(err) ?? ((err instanceof Error && err.message) || "Couldn't sign in. Check your email and password."))
        } finally {
            setIsLoading(false)
        }
    }

    return (
        <AuthLayout title="Sign in" description="Your stock research, portfolios and alerts.">
            <form onSubmit={handleLogin} className="space-y-4">
                <AuthField id="email" label="Email" type="email" autoComplete="email" placeholder="you@example.com"
                    value={email} onChange={e => setEmail(e.target.value)} required />
                <AuthField id="password" label="Password" type="password" autoComplete="current-password"
                    aside={<Link className="text-xs text-primary hover:underline" to="/reset-password">Forgot password?</Link>}
                    value={password} onChange={e => setPassword(e.target.value)} required />
                {needsCode && (
                    <AuthField id="totp-code" label="Two-factor code" autoComplete="one-time-code" inputMode="numeric" placeholder="123456" autoFocus
                        hint={<>The 6-digit code from your authenticator app, or a recovery code.</>}
                        value={totpCode} onChange={e => setTotpCode(e.target.value)} required />
                )}
                {needsCode && passkeySupported() && (
                    <Button type="button" variant="outline" className="w-full" onClick={() => void signInWithDevice()}
                        disabled={isLoading || !email || !password}>Use a device passkey</Button>
                )}
                {error && <AuthError>{error}</AuthError>}
                <Button type="submit" className="w-full" disabled={isLoading}>{isLoading ? "Signing in…" : "Sign in"}</Button>
                {googleEnabled && (
                    <Button type="button" variant="outline" className="w-full" disabled={isLoading}
                        onClick={() => window.location.assign(`${api.defaults.baseURL}/auth/google/start`)}>
                        Continue with Google
                    </Button>
                )}
                <p className="text-center text-sm text-muted-foreground">
                    New here? <Link to="/register" className="text-primary hover:underline">Create an account</Link>
                </p>
            </form>
        </AuthLayout>
    )
}
