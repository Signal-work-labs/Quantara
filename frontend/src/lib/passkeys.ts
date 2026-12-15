import api from "@/lib/api"

export function passkeySupported(): boolean {
    return window.isSecureContext && typeof PublicKeyCredential !== "undefined"
        && typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function"
        && typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function"
        && typeof PublicKeyCredential.prototype.toJSON === "function"
}

export async function addPasskey(password: string, code: string, label: string): Promise<void> {
    const { data } = await api.post<{ ceremony: string; options: PublicKeyCredentialCreationOptionsJSON }>(
        "/auth/passkeys/register/options", { password, code, label },
    )
    const credential = await navigator.credentials.create({
        publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(data.options),
    })
    if (!(credential instanceof PublicKeyCredential)) throw new Error("Passkey setup was cancelled.")
    await api.post("/auth/passkeys/register/verify", { ceremony: data.ceremony, credential: credential.toJSON() })
}

export async function signInWithPasskey(email: string, password: string): Promise<string> {
    const { data } = await api.post<{ ceremony: string; options: PublicKeyCredentialRequestOptionsJSON }>(
        "/auth/passkeys/login/options", { email, password },
    )
    const credential = await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(data.options),
    })
    if (!(credential instanceof PublicKeyCredential)) throw new Error("Passkey sign-in was cancelled.")
    const result = await api.post<{ access_token: string }>("/auth/passkeys/login/verify", {
        ceremony: data.ceremony, credential: credential.toJSON(),
    })
    return result.data.access_token
}

export const APP_LOCK_KEY = "quantara-app-lock"  // remembered so a fresh sign-in on this device turns it back on

export async function unlockWithPasskey(): Promise<string> {
    const { data } = await api.post<{ ceremony: string; options: PublicKeyCredentialRequestOptionsJSON }>("/auth/passkeys/unlock/options")
    const credential = await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(data.options),
    })
    if (!(credential instanceof PublicKeyCredential)) throw new Error("Unlock was cancelled.")
    const result = await api.post<{ access_token: string }>("/auth/passkeys/unlock/verify", {
        ceremony: data.ceremony, credential: credential.toJSON(),
    })
    return result.data.access_token
}

export async function setAppLock(on: boolean): Promise<string> {
    const { data } = await api.post<{ access_token: string }>("/auth/passkeys/lock", { on })
    if (on) localStorage.setItem(APP_LOCK_KEY, "1")
    else localStorage.removeItem(APP_LOCK_KEY)
    return data.access_token
}
