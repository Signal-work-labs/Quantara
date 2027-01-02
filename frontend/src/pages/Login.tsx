import { useEffect, useRef, useState } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { AFTER_SIGN_IN } from "@/components/ProtectedRoute"
import AuthLayout, { AuthError, AuthField } from "@/components/AuthLayout"
import { Button } from "@/components/ui/button"
import { api, apiErrorDetail, refreshAccessToken } from "@/lib/api"
import { passkeySupported, signInWithPasskey } from "@/lib/passkeys"
import { useAuth } from "@/context/AuthContext"
import type { User } from "@/types"

// Why Google sign-in came back without a session (the server's ?google= value)
const GOOGLE_ERRORS: Record<string, string> = {
    not_allowed: "This Google account doesn't have access to Quantara.",
    expired: "That Google sign-in expired. Try again.",
    cancelled: "Google sign-in was cancelled.",
    unavailable: "Google sign-in isn't set up on this server.",
    failed: "Google sign-in didn't finish. Try again.",
}

export default function Login() {
    const { login } = useAuth()
    const [params] = useSearchParams()
    const location = useLocation()
    const navigate = useNavigate()
    const google = params.get("google")  // set when Google sign-in sends the browser back here
    const [email, setEmail] = useState("")
    const [password, setPassword] = useState("")
    // Shown once the server says this account needs a two-factor code
    const [needsCode, setNeedsCode] = useState(false)
    // Google signed them in, but the account has two-factor login on: the code finishes it
    const [googleCode, setGoogleCode] = useState(google === "code")
    const [totpCode, setTotpCode] = useState("")
    const [isLoading, setIsLoading] = useState(google === "done" || params.has("demo"))
    const [error, setError] = useState<string | null>(
        google && google !== "done" && google !== "code" ? GOOGLE_ERRORS[google] ?? GOOGLE_ERRORS.failed : null)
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
        // Back from Google: restore where sign-in was headed (saved on the button click), only a same-site path
        const saved = sessionStorage.getItem(AFTER_SIGN_IN)
        const from = google === "done" && saved && /^\/(?![/\\])/.test(saved) ? new URL(saved, window.location.origin) : null
        navigate("/login", { replace: true, state: from ? { from: { pathname: from.pathname, search: from.search } } : null })
        if (google !== "done") return
        // The server set the session cookie on the way back; trade it for an access token
        refreshAccessToken().then(completeSignIn)
            .catch(() => setError(GOOGLE_ERRORS.failed))
            .finally(() => setIsLoading(false))
    }, [])  // eslint-disable-line react-hooks/exhaustive-deps -- once, on arrival

    // The shared demo: no password, sample data, read-only. /login?demo opens it straight away (the /welcome/ button)
    const startDemo = () => api.post<{ access_token: string }>("/auth/demo")
        .then(r => completeSignIn(r.data.access_token))
        .catch(err => setError(apiErrorDetail(err) ?? "The demo didn’t open. Try again."))
        .finally(() => setIsLoading(false))
    const openDemo = () => {
        setIsLoading(true)
        setError(null)
        void startDemo()
    }

    const demoStarted = useRef(false)  // React's dev double-run of effects would open it twice
    useEffect(() => {
        if (params.has("demo") && !demoStarted.current) { demoStarted.current = true; void startDemo() }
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
            const { data } = googleCode
                ? await api.post<{ access_token: string }>("/auth/google/verify", { code: totpCode })
                : await api.post<{ access_token: string }>("/auth/login", {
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

    const codeField = (
        <AuthField id="totp-code" label="Two-factor code" autoComplete="one-time-code" placeholder="123456" autoFocus
            hint={<>The 6-digit code from your authenticator app, or a recovery code.</>}
            value={totpCode} onChange={e => setTotpCode(e.target.value)} required />
    )

    if (googleCode) return (
        <AuthLayout title="One more step" description="Google confirmed your account. Enter your two-factor code to finish signing in.">
            <form onSubmit={handleLogin} className="space-y-4">
                {codeField}
                {error && <AuthError>{error}</AuthError>}
                <Button type="submit" className="w-full" disabled={isLoading}>{isLoading ? "Signing in…" : "Sign in"}</Button>
                <Button type="button" variant="ghost" className="w-full" disabled={isLoading}
                    onClick={() => { setGoogleCode(false); setTotpCode(""); setError(null) }}>
                    Use email and password instead
                </Button>
            </form>
        </AuthLayout>
    )

    return (
        <AuthLayout title="Sign in" description="Your stock research, portfolios and alerts.">
            <form onSubmit={handleLogin} className="space-y-4">
                <AuthField id="email" label="Email" type="email" autoComplete="email" placeholder="you@example.com"
                    value={email} onChange={e => setEmail(e.target.value)} required />
                <AuthField id="password" label="Password" type="password" autoComplete="current-password"
                    aside={<Link className="text-xs text-primary hover:underline" to="/reset-password">Forgot password?</Link>}
                    value={password} onChange={e => setPassword(e.target.value)} required />
                {needsCode && codeField}
                {needsCode && passkeySupported() && (
                    <Button type="button" variant="outline" className="w-full" onClick={() => void signInWithDevice()}
                        disabled={isLoading || !email || !password}>Use a device passkey</Button>
                )}
                {error && <AuthError>{error}{error === GOOGLE_ERRORS.not_allowed && (
                    <> <Link to="/request-access" className="font-medium underline">Request access</Link> with this Google address and you'll get in once it's approved.</>
                )}</AuthError>}
                <Button type="submit" className="w-full" disabled={isLoading}>{isLoading ? "Signing in…" : "Sign in"}</Button>
                {googleEnabled && (
                    <Button type="button" variant="outline" className="w-full" disabled={isLoading}
                        onClick={() => {
                            const from = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from
                            if (from?.pathname) sessionStorage.setItem(AFTER_SIGN_IN, from.pathname + (from.search ?? ""))
                            else sessionStorage.removeItem(AFTER_SIGN_IN)
                            window.location.assign(`${api.defaults.baseURL}/auth/google/start`)
                        }}>
                        Continue with Google
                    </Button>
                )}
                <Button type="button" variant="ghost" className="w-full" disabled={isLoading} onClick={() => void openDemo()}>
                    Try the demo, no account needed
                </Button>
                <p className="text-center text-sm text-muted-foreground">
                    New here? <Link to="/request-access" className="text-primary hover:underline">Request access</Link>
                </p>
            </form>
            <p className="mt-4 border-t border-border pt-4 text-center text-sm text-muted-foreground">
                Just exploring? <a href="/tools/calculators/" className="text-primary hover:underline">Try free investment calculators</a> without signing in.
            </p>
        </AuthLayout>
    )
}
