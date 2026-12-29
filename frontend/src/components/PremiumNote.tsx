import { useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import { useAuth } from "@/context/AuthContext"

/** Shown in place of a feature the user's plan doesn't include. */
export default function PremiumNote({ what }: { what: string }) {
    const { user } = useAuth()
    const navigate = useNavigate()
    if (user?.is_demo)  // the request-access page signs the demo out once it's open
        return (
            <Notice title="Premium feature" action={<Button size="sm" onClick={() => navigate("/request-access")}>Sign up to try it</Button>}>
                {what} isn't part of the demo. Sign up to try it with your own portfolio.
            </Notice>
        )
    return (
        <Notice title="Premium feature">
            {what} is part of the premium plan. Ask the person who invited you to upgrade your account.
        </Notice>
    )
}
