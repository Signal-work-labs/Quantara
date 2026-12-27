import { Bell, BellRing } from "lucide-react"
import { Button } from "@/components/ui/button"
import { reminderKey, useReminders, useToggleReminder, type ReminderInput } from "@/hooks/useReminders"

/** "Set reminder" for a dated event: the afternoon before, it shows in the bell (and Slack or email, if on). */
export default function ReminderButton({ event }: { event: ReminderInput | null }) {
    const { data: reminders = [] } = useReminders()
    const toggle = useToggleReminder()
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })  // YYYY-MM-DD in IST
    if (!event || event.event_date < today) return null
    const existing = reminders.find(r => reminderKey(r) === reminderKey(event))
    return (
        <Button variant={existing ? "secondary" : "outline"} size="xs" disabled={toggle.isPending}
            aria-pressed={!!existing} aria-label={existing ? `Remove reminder: ${event.label}` : `Set reminder: ${event.label}`}
            title={toggle.isError ? "Couldn't update the reminder; try again" : existing ? "You'll be reminded the afternoon before. Click to remove." : "Remind me the afternoon before"}
            onClick={() => toggle.mutate({ event, existing })}>
            {existing ? <BellRing className="size-3.5" aria-hidden="true" /> : <Bell className="size-3.5" aria-hidden="true" />}
            {existing ? "Reminder set" : "Set reminder"}
        </Button>
    )
}
