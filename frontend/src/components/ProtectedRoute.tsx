import { Navigate, useLocation } from "react-router-dom"
import { useAuth } from "@/context/AuthContext"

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

    return <>{children}</>
}

/** Sign-in and sign-up pages: someone already signed in goes on to where they were headed, else the dashboard. */
export function GuestRoute({ children }: ProtectedRouteProps) {
    const { token, user, isLoading } = useAuth()
    const location = useLocation()

    if (isLoading) return <SigningIn />
    if (token && user) {
        const from = (location.state as { from?: { pathname?: string; search?: string } } | null)?.from
        // the query string too: the OAuth consent page needs its ?request=
        return <Navigate to={from?.pathname && from.pathname !== location.pathname ? from.pathname + (from.search ?? "") : "/"} replace />
    }
    return <>{children}</>
}
