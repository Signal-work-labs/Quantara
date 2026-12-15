import { createContext, useContext, useEffect, useState } from "react"
import type { AuthState, User } from "@/types"
import { useQueryClient } from "@tanstack/react-query"
import LockScreen from "@/components/LockScreen"
import api, { APP_LOCKED_EVENT, isAppLocked, refreshAccessToken, setAccessToken } from "@/lib/api"
import { APP_LOCK_KEY, setAppLock } from "@/lib/passkeys"

const initialState: AuthState = {
    user: null,
    token: null,
    isLoading: true,
    login: () => null,
    logout: () => null,
    setSessionToken: () => null,
}

// Back after longer than this in the background: locked again (when the app lock is on for this device)
const LOCK_AFTER_HIDDEN_MS = 5 * 60 * 1000

export const AuthContext = createContext<AuthState>(initialState)

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const queryClient = useQueryClient()
    // The profile is cached for display; the session itself is the httpOnly refresh cookie.
    const [user, setUser] = useState<User | null>(() => {
        const storedUser = localStorage.getItem("quantara_user")
        if (!storedUser) return null
        try {
            return JSON.parse(storedUser)
        } catch (e) {
            console.error("Failed to parse stored user", e)
            localStorage.removeItem("quantara_user")
            return null
        }
    })
    const [token, setToken] = useState<string | null>(null)
    const [locked, setLocked] = useState(false)
    // Only a remembered user needs the cookie exchange before protected pages render
    const [isLoading, setIsLoading] = useState(user !== null)

    useEffect(() => {
        if (!isLoading) return
        refreshAccessToken()
            .then(setToken)
            .catch(err => {
                if (isAppLocked(err)) return setLocked(true)  // signed in, but this device wants a passkey first
                setUser(null)
                localStorage.removeItem("quantara_user")
            })
            .finally(() => setIsLoading(false))
    }, [isLoading])

    useEffect(() => {
        const lock = () => {
            setAccessToken(null)  // without it the server won't refresh this device's session until it unlocks
            setToken(null)
            setLocked(true)
        }
        let hiddenAt = 0
        const onVisibility = () => {
            if (document.visibilityState === "hidden") hiddenAt = Date.now()
            else if (hiddenAt && Date.now() - hiddenAt > LOCK_AFTER_HIDDEN_MS && localStorage.getItem(APP_LOCK_KEY)) lock()
        }
        window.addEventListener(APP_LOCKED_EVENT, lock)
        document.addEventListener("visibilitychange", onVisibility)
        return () => {
            window.removeEventListener(APP_LOCKED_EVENT, lock)
            document.removeEventListener("visibilitychange", onVisibility)
        }
    }, [])

    const setSessionToken = (newToken: string) => {
        setAccessToken(newToken)
        setToken(newToken)
        setLocked(false)
    }

    const login = (newToken: string, newUser: User) => {
        setSessionToken(newToken)
        setUser(newUser)
        localStorage.setItem("quantara_user", JSON.stringify(newUser))
        // A full sign-in starts unlocked; turn this device's lock back on if it was on
        if (localStorage.getItem(APP_LOCK_KEY)) setAppLock(true).then(setSessionToken).catch(() => {})
    }

    const logout = () => {
        // Revokes all tokens server-side and clears the refresh cookie
        api.post("/auth/logout").catch(() => {})
        setAccessToken(null)
        setToken(null)
        setLocked(false)
        setUser(null)
        localStorage.removeItem("quantara_user")
        // Don't leave this user's cached data for whoever signs in next
        queryClient.clear()
    }

    const value = {
        user,
        token,
        isLoading,
        login,
        logout,
        setSessionToken,
    }

    return (
        <AuthContext.Provider value={value}>
            {locked && user ? <LockScreen email={user.email} onUnlock={setSessionToken} onSignOut={logout} /> : children}
        </AuthContext.Provider>
    )
}

export const useAuth = () => {
    const context = useContext(AuthContext)
    if (context === undefined) {
        throw new Error("useAuth must be used within an AuthProvider")
    }
    return context
}
