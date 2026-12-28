import { Notice } from "@/components/ui/feedback"

/** Shown in place of a feature the user's plan doesn't include. */
export default function PremiumNote({ what }: { what: string }) {
    return (
        <Notice title="Premium feature">
            {what} is part of the premium plan. Ask the person who invited you to upgrade your account.
        </Notice>
    )
}
