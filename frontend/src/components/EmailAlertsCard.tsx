import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import Panel from "@/components/Panel"
import PremiumNote from "@/components/PremiumNote"
import { useFeature } from "@/hooks/useUserProfile"
import { Notice } from "@/components/ui/feedback"
import { Switch } from "@/components/ui/switch"
import api, { apiErrorDetail } from "@/lib/api"

interface EmailStatus {
    email: string
    email_alerts: boolean
    email_available: boolean
}

/** Alerts and digests by email, beside (or instead of) Slack. */
export default function EmailAlertsCard() {
    const queryClient = useQueryClient()
    const { data } = useQuery({
        queryKey: ["email-alerts"],
        queryFn: async () => (await api.get<EmailStatus>("/users/me")).data,
    })
    const allowed = useFeature("email_alerts")
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const toggle = async (enabled: boolean) => {
        setBusy(true)
        setError(null)
        try {
            await api.put("/users/email-alerts", { enabled })
            await queryClient.invalidateQueries({ queryKey: ["email-alerts"] })
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't save that. Please try again.")
        } finally {
            setBusy(false)
        }
    }

    return (
        <Panel id="email-alerts" title="Email alerts">
            <div className="p-4 space-y-3">
                {allowed === false && !data?.email_alerts ? <PremiumNote what="Email alerts and digests" /> : <>
                <Switch
                    label="Send alerts and digests by email"
                    description={data ? `Price alerts, new results and filings on your stocks, and the daily, weekly and monthly digests, sent to ${data.email}.` : undefined}
                    checked={!!data?.email_alerts}
                    onCheckedChange={toggle}
                    disabled={!data || busy || (!data.email_available && !data.email_alerts)}
                />
                {data && !data.email_available && (
                    <p className="text-xs text-muted-foreground">This server can't send email yet. Its owner needs to set SMTP_HOST and SMTP_FROM.</p>
                )}
                {error && <Notice tone="error">{error}</Notice>}
                </>}
            </div>
        </Panel>
    )
}
