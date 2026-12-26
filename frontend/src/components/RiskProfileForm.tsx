import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import apiClient, { apiErrorDetail } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { Field, InputGroup } from "@/components/ui/field"
import { InfoTip } from "@/components/ui/info"
import { Slider } from "@/components/ui/slider"
import { Segmented } from "@/components/ui/tabs"
import { Save } from "lucide-react"
import type { UserProfile } from "@/hooks/useUserProfile"

// The sectors stocks are filed under (Yahoo's names)
const SECTORS = ["Communication Services", "Consumer Discretionary", "Consumer Staples", "Energy", "Financials", "Healthcare",
    "Industrials", "Materials", "Real Estate", "Technology", "Utilities"]

// Keep in step with the backend: RISK_BAND_MAX + RISK_SLACK (stock_call.py) and DEFAULT_MIX (portfolio_balance.py)
export const RISK_LEVELS = [
    { level: "Conservative", meaning: "You want steadier value and can accept lower returns.", fits: "Fits stocks with a risk score up to 33/100; above 48 a stock can't be a Buy for you.", mix: "50% equity, 35% debt, 10% cash, 5% gold" },
    { level: "Moderate", meaning: "You want growth and can sit through some ups and downs.", fits: "Fits risk scores 34 to 66; above 81 a stock can't be a Buy for you.", mix: "70% equity, 20% debt, 5% cash, 5% gold" },
    { level: "Aggressive", meaning: "You want the most growth and can stay calm through big falls.", fits: "Any risk score fits.", mix: "85% equity, 5% debt, 5% cash, 5% gold" },
] as const

/** The risk profile every verdict, idea and portfolio check is judged against; Account and first-login setup. */
export default function RiskProfileForm({ profile, onSaved, submitLabel = "Save risk profile" }: { profile: UserProfile; onSaved?: () => void; submitLabel?: string }) {
    const [riskLevel, setRiskLevel] = useState(profile.risk_level || "Moderate")
    const [volatilityTolerance, setVolatilityTolerance] = useState(profile.volatility_tolerance ?? 50)
    const [horizon, setHorizon] = useState(profile.investment_horizon ?? 12)
    const [sectors, setSectors] = useState<Set<string>>(() => new Set(Object.entries(profile.sector_preferences ?? {}).filter(([, v]) => v > 0).map(([k]) => k)))
    const [updating, setUpdating] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [success, setSuccess] = useState(false)
    const queryClient = useQueryClient()
    useEffect(() => { if (!success) return; const t = setTimeout(() => setSuccess(false), 3000); return () => clearTimeout(t) }, [success])
    const chosen = RISK_LEVELS.find(r => r.level === riskLevel)

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault()
        setUpdating(true)
        setError(null)
        setSuccess(false)
        try {
            const res = await apiClient.post<UserProfile>("/users/risk-profile", {
                risk_level: riskLevel,
                volatility_tolerance: volatilityTolerance,
                investment_horizon: horizon,
                sector_preferences: Object.fromEntries([...sectors].map(s => [s, 1])),
            })
            queryClient.setQueryData(["userProfile"], res.data)
            queryClient.invalidateQueries({ queryKey: ["portfolioBalance"] })
            setSuccess(true)
            onSaved?.()
        } catch (err) {
            setError(apiErrorDetail(err) ?? "Couldn't save. Please try again.")
        } finally {
            setUpdating(false)
        }
    }

    return (
        <form onSubmit={handleSave} className="p-4 space-y-5">
            <div className="space-y-1.5">
                <span className="flex items-center gap-1 text-sm font-medium">Risk level
                    <InfoTip about="risk levels">
                        <span className="block space-y-2">
                            {RISK_LEVELS.map(r => (
                                <span key={r.level} className="block"><strong className="font-semibold">{r.level}:</strong> {r.meaning} {r.fits} Balance check starts at {r.mix}.</span>
                            ))}
                        </span>
                    </InfoTip>
                </span>
                <Segmented label="Risk level" value={riskLevel} onValueChange={setRiskLevel} items={RISK_LEVELS.map(r => ({ value: r.level, label: r.level }))} />
                {chosen && <p className="text-xs text-muted-foreground">{chosen.meaning} {chosen.fits}</p>}
            </div>
            <div className="space-y-1.5 max-w-md">
                <div className="flex justify-between text-sm">
                    <span className="font-medium">How much price swing you accept</span>
                    <span className="tabular-nums">{volatilityTolerance}</span>
                </div>
                <Slider label="How much price swing you accept" min={0} max={100} value={volatilityTolerance} onValueChange={setVolatilityTolerance} />
                <p className="text-xs text-muted-foreground">0 avoids volatile stocks; 100 doesn't mind them. Weighs how ideas are ranked.</p>
            </div>
            <Field label="When you'll need the money" className="max-w-md"
                description="Under 36 months, the balance check's starting mix is one step more cautious than your risk level. A mix you've saved isn't changed.">
                <InputGroup suffix="months" className="w-40" type="number" inputMode="numeric" min={1} max={600} step={1} value={horizon}
                    onChange={e => setHorizon(Math.max(1, Math.round(Number(e.target.value) || 1)))} />
            </Field>
            <fieldset className="space-y-1.5">
                <legend className="text-sm font-medium">Sectors you prefer</legend>
                <div className="flex flex-wrap gap-2">
                    {SECTORS.map(sector => (
                        <Button key={sector} variant="outline" size="xs" aria-pressed={sectors.has(sector)}
                            className="aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary"
                            onClick={() => setSectors(prev => {
                                const next = new Set(prev)
                                if (next.has(sector)) next.delete(sector); else next.add(sector)
                                return next
                            })}>
                            {sector}
                        </Button>
                    ))}
                </div>
                <p className="text-xs text-muted-foreground">Marked "your sector" in Ideas and Find stocks. It doesn't change any scores.</p>
            </fieldset>
            {error && <Notice tone="error">{error}</Notice>}
            {success && <Notice tone="success">Saved.</Notice>}
            <Button type="submit" loading={updating}>
                {!updating && <Save aria-hidden="true" />}{updating ? "Saving…" : submitLabel}
            </Button>
        </form>
    )
}
