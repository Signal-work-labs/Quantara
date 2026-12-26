import { useLocation, useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import RiskProfileForm from "@/components/RiskProfileForm"
import { useUserProfile } from "@/hooks/useUserProfile"
import { SETUP_SKIPPED } from "@/components/ProtectedRoute"

/** First sign-in: pick a risk profile before verdicts are judged against a guessed one. */
export default function Setup() {
    const { data: user, isPending, isError } = useUserProfile()
    const navigate = useNavigate()
    const from = (useLocation().state as { from?: { pathname?: string; search?: string } } | null)?.from
    const next = () => navigate(from?.pathname && from.pathname !== "/setup" ? from.pathname + (from.search ?? "") : "/", { replace: true })
    const skip = () => { sessionStorage.setItem(SETUP_SKIPPED, "1"); next() }

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-4xl mx-auto">
            <PageHeader title="Set up your account" description="One step: tell Quantara how much risk suits you. Every verdict, idea and portfolio check is judged against it, and you can change it any time in Account." />
            <Panel id="risk-profile" title="Risk profile" description="Not sure? Moderate is a sensible start."
                action={<Button variant="ghost" size="sm" onClick={skip}>Skip for now</Button>}>
                {isPending ? <PanelSkeleton rows={3} />
                    : isError || !user ? <div className="p-4"><Notice tone="error">Couldn't load your profile. Try signing in again.</Notice></div>
                    : <RiskProfileForm profile={user} onSaved={next} submitLabel="Save and continue" />}
            </Panel>
        </div>
    )
}
