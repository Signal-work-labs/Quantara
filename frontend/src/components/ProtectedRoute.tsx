import { Navigate, useLocation } from "react-router-dom"
import { useAuth } from "@/context/AuthContext"
import { useUserProfile } from "@/hooks/useUserProfile"

/** sessionStorage: "Skip for now" on first-login setup, asked again next session */
export const SETUP_SKIPPED = "quantara_setup_skipped"
/** sessionStorage: where to go after Google sign-in, which leaves the app and loses router state */
export const AFTER_SIGN_IN = "quantara_after_sign_in"
// Pages that work before setup: the setup itself, Account (same form), and OAuth consent mid-flow
const BEFORE_SETUP = ["/setup", "/account", "/oauth/consent"]

interface ProtectedRouteProps {
    children: React.ReactNode
}

const SigningIn = () => (
    <div className="flex-1 flex items-center justify-center min-h-[50vh] text-muted-foreground text-sm">
        Signing you in…
    </div>
)

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
    const { token, user, isLoading } = useAuth()
    const location = useLocation()

    if (isLoading) return <SigningIn />

    if (!token || !user) {
        // A signed-out visitor to the home address sees the public landing page (a plain file, so a full load);
        // the dev server doesn't build it, so there it's sign-in as before
        if (import.meta.env.PROD && location.pathname === "/") {
            window.location.replace("/welcome/")
            return <SigningIn />
        }
        return <Navigate to="/login" state={{ from: location }} replace />
    }

    return <SetupGate>{children}</SetupGate>
}

/** First sign-in (no risk level chosen yet) goes to setup first, then on to where it was headed. */
function SetupGate({ children }: ProtectedRouteProps) {
    const { data: profile } = useUserProfile()
    const location = useLocation()
    if (profile?.risk_level === null && !BEFORE_SETUP.includes(location.pathname) && !sessionStorage.getItem(SETUP_SKIPPED)) {
        return <Navigate to="/setup" state={{ from: location }} replace />
    }
    return <>{children}</>
}

/** Sign-in and sign-up pages: someone already signed in goes on to where they were headed, else the dashboard. */
export function GuestRoute({ children }: ProtectedRouteProps) {
    const { token, user, isLoading } = useAuth()
    const location = useLocation()

    if (isLoading) return <SigningIn />
    // the demo may open /request-access (from "Sign up to try it"); that page signs it out
    if (token && user && !(user.is_demo && location.pathname === "/request-access")) {
        const from = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from
        // the query string too: the OAuth consent page needs its ?request=
        return <Navigate to={from?.pathname && from.pathname !== location.pathname ? from.pathname + (from.search ?? "") : "/"} replace />
    }
    return <>{children}</>
}
