import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { api, apiErrorDetail } from "@/lib/api"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelMessage, PanelSkeleton } from "@/components/Panel"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Input } from "@/components/ui/field"
import { Segmented } from "@/components/ui/tabs"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"
import { useUserProfile } from "@/hooks/useUserProfile"

interface AccessRequest { id: number; email: string; note: string; created_at: string }
interface UserRow { id: number; email: string; plan: "free" | "premium"; is_active: boolean; created_at: string }
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })

/** Admins only (ADMIN_EMAILS on the server): approve who joins, and choose each user's plan. */
export default function Admin() {
    const { data: me } = useUserProfile()
    if (me && !me.is_admin) {
        return <div className="p-4 md:p-6 max-w-4xl mx-auto"><Notice tone="error" title="Admins only">This page is for the people who run this Quantara.</Notice></div>
    }
    return (
        <div className="p-4 md:p-6 space-y-6 max-w-4xl mx-auto">
            <PageHeader title="Admin" description="Approve access requests, choose what each user's plan includes, and see which pages get used." />
            <Requests />
            <Users />
            <Usage />
        </div>
    )
}

function Requests() {
    const queryClient = useQueryClient()
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["admin", "requests"],
        queryFn: async () => (await api.get<AccessRequest[]>("/admin/requests")).data,
    })
    const [approved, setApproved] = useState<{ email: string; link: string; emailed: boolean } | null>(null)
    const [busy, setBusy] = useState<number | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [email, setEmail] = useState("")

    const add = async (e: React.FormEvent) => {
        e.preventDefault()
        setBusy(0)
        setError(null)
        try {
            const { data } = await api.post<{ link: string; emailed: boolean }>("/admin/access", { email: email.trim() })
            setApproved({ email: email.trim(), ...data })
            setEmail("")
            await queryClient.invalidateQueries({ queryKey: ["admin", "requests"] })
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't add them. Please try again.")
        } finally {
            setBusy(null)
        }
    }

    const decide = async (r: AccessRequest, approve: boolean) => {
        setBusy(r.id)
        setError(null)
        try {
            if (approve) {
                const { data } = await api.post<{ link: string; emailed: boolean }>(`/admin/requests/${r.id}/approve`)
                setApproved({ email: r.email, ...data })
            } else {
                await api.post(`/admin/requests/${r.id}/decline`)
            }
            await queryClient.invalidateQueries({ queryKey: ["admin", "requests"] })
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't save that. Please try again.")
        } finally {
            setBusy(null)
        }
    }

    return (
        <Panel id="access-requests" title="Access requests" description="Approving creates a one-time invite link that works for 7 days, and lets that address sign in with Google.">
            <form onSubmit={e => void add(e)} className="flex flex-wrap items-end gap-2 p-4 pb-0">
                <label className="min-w-0 flex-1 text-sm">
                    <span className="mb-1 block font-medium">Add someone</span>
                    <Input type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" className="h-9" />
                </label>
                <Button type="submit" size="sm" loading={busy === 0} disabled={busy !== null}>Add</Button>
            </form>
            {approved && (
                <div className="p-4 pb-0">
                    <Notice tone="success" title={approved.emailed ? `Invite emailed to ${approved.email}` : `Send this link to ${approved.email}`} onDismiss={() => setApproved(null)}>
                        {!approved.emailed && <p>Email isn't set up on this server, so copy the link and send it yourself.</p>}
                        <Input readOnly aria-label="Invite link" value={approved.link} onFocus={e => e.target.select()} className="mt-2 h-8 font-mono text-xs" />
                        <Button size="xs" className="mt-2" onClick={() => void navigator.clipboard?.writeText(approved.link)}>Copy link</Button>
                    </Notice>
                </div>
            )}
            {error && <div className="p-4 pb-0"><Notice tone="error">{error}</Notice></div>}
            {isLoading ? <PanelSkeleton /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load the requests.</PanelMessage>
                : !data?.length ? <PanelMessage>No requests waiting.</PanelMessage> : (
                    <ul className="divide-y divide-border">
                        {data.map(r => (
                            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
                                <div className="min-w-0">
                                    <p className="font-medium break-all">{r.email}</p>
                                    {r.note && <p className="text-muted-foreground whitespace-pre-wrap">{r.note}</p>}
                                    <p className="text-xs text-muted-foreground">Asked {day(r.created_at)}</p>
                                </div>
                                <div className="flex gap-2">
                                    <Button size="sm" loading={busy === r.id} disabled={busy !== null} onClick={() => void decide(r, true)} aria-label={`Approve ${r.email}`}>Approve</Button>
                                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(r, false)} aria-label={`Decline ${r.email}`}>Decline</Button>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
        </Panel>
    )
}

function Users() {
    const queryClient = useQueryClient()
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["admin", "users"],
        queryFn: async () => (await api.get<UserRow[]>("/admin/users")).data,
    })
    const [error, setError] = useState<string | null>(null)

    const setPlan = async (u: UserRow, plan: UserRow["plan"]) => {
        setError(null)
        try {
            await api.put(`/admin/users/${u.id}/plan`, { plan })
            await queryClient.invalidateQueries({ queryKey: ["admin", "users"] })
            await queryClient.invalidateQueries({ queryKey: ["userProfile"] })  // in case it was your own
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't change the plan. Please try again.")
        }
    }

    return (
        <Panel id="users" title="Users" description="Premium adds Kosh, AI assistants (MCP) and email alerts. A change applies on the user's next request.">
            {error && <div className="p-4 pb-0"><Notice tone="error">{error}</Notice></div>}
            {isLoading ? <PanelSkeleton /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load the users.</PanelMessage> : (
                <ul className="divide-y divide-border">
                    {data?.map(u => (
                        <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                            <div className="min-w-0">
                                <p className="font-medium break-all">{u.email}</p>
                                <p className="text-xs text-muted-foreground">Joined {day(u.created_at)}{u.is_active ? "" : " · deactivated"}</p>
                            </div>
                            <Segmented label={`Plan for ${u.email}`} value={u.plan} onValueChange={p => void setPlan(u, p)}
                                items={[{ value: "free", label: "Free" }, { value: "premium", label: "Premium" }]} />
                        </li>
                    ))}
                </ul>
            )}
        </Panel>
    )
}

interface UsageReport {
    days: number
    pages: { page: string; visits: number; people: number }[]
}

const USAGE_DAYS = [7, 30, 90] as const

/** Which pages people open, so features are kept or cut on evidence. */
function Usage() {
    const [days, setDays] = useState<(typeof USAGE_DAYS)[number]>(30)
    const { data, isLoading, isError, refetch } = useQuery({
        queryKey: ["admin", "usage", days],
        queryFn: async () => (await api.get<UsageReport>("/usage", { params: { days } })).data,
    })
    return (
        <Panel id="usage" title="Page visits" description="How often each page was opened, and by how many people. Counted since this was added; the demo counts as one person."
            action={<Segmented label="Period" size="xs" value={String(days)} onValueChange={v => setDays(Number(v) as (typeof USAGE_DAYS)[number])}
                items={USAGE_DAYS.map(d => ({ value: String(d), label: `${d} days` }))} />}>
            {isLoading ? <PanelSkeleton /> : isError ? <PanelMessage alert onRetry={() => void refetch()}>Couldn't load page visits.</PanelMessage>
                : !data?.pages?.length ? <PanelMessage>No visits recorded in this period yet.</PanelMessage> : (
                    <Table bleed>
                        <THead><tr><Th>Page</Th><Th numeric>Visits</Th><Th numeric>People</Th></tr></THead>
                        <TBody>
                            {data.pages.map(p => (
                                <Tr key={p.page}><Td className="font-mono text-xs">/{p.page === "home" ? "" : p.page}</Td><Td numeric>{p.visits}</Td><Td numeric>{p.people}</Td></Tr>
                            ))}
                        </TBody>
                    </Table>
                )}
        </Panel>
    )
}
