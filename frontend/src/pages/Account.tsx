import { Notice } from "@/components/ui/feedback"
import PageHeader from "@/components/PageHeader"
import Panel, { PanelSkeleton } from "@/components/Panel"
import RiskProfileForm from "@/components/RiskProfileForm"
import ChangePasswordCard from "@/components/ChangePasswordCard"
import PasskeyCard from "@/components/PasskeyCard"
import TwoFactorCard from "@/components/TwoFactorCard"
import RecentActivityCard from "@/components/RecentActivityCard"
import YourDataCard from "@/components/YourDataCard"
import { useUserProfile } from "@/hooks/useUserProfile"

export default function Account() {
    const { data: user, isPending, isError } = useUserProfile()

    return (
        <div className="p-4 md:p-6 space-y-6 max-w-4xl mx-auto">
            <PageHeader info="Your risk profile here sets how every verdict, idea and portfolio check is judged. Sign-in, security and data controls are below." title="Account" description={user ? <>Signed in as <span className="text-foreground">{user.email}</span>.</> : "Your risk profile, password, sign-in security and data."} />

            <Panel id="risk-profile" title="Risk profile" description="Verdicts, ideas and portfolio checks are judged against this.">
                {isPending ? <PanelSkeleton rows={3} />
                    : isError || !user ? <div className="p-4"><Notice tone="error">Couldn't load your profile. Try signing in again.</Notice></div>
                    : <RiskProfileForm profile={user} />}
            </Panel>

            <ChangePasswordCard />
            <TwoFactorCard />
            <PasskeyCard />
            <RecentActivityCard />
            <YourDataCard />
        </div>
    )
}
