import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '@/lib/api';

export type ReminderKind = 'results' | 'corporate_action' | 'ipo';
export interface Reminder { id: number; ticker: string; kind: ReminderKind; event_date: string; label: string; sent_at: string | null }
export type ReminderInput = Omit<Reminder, 'id' | 'sent_at'>;

const KEY = ['reminders'];
export const reminderKey = (r: Pick<Reminder, 'ticker' | 'kind' | 'event_date'>) => `${r.ticker.toUpperCase()}|${r.kind}|${r.event_date}`;

export const useReminders = () => useQuery({
    queryKey: KEY,
    queryFn: async () => (await apiClient.get<Reminder[]>('/alerts/reminders/')).data,
    staleTime: 5 * 60 * 1000,
});

/** Set a reminder, or remove it when `existing` is given. */
export const useToggleReminder = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ event, existing }: { event: ReminderInput; existing?: Reminder }) => {
            if (existing) await apiClient.delete(`/alerts/reminders/${existing.id}`);
            else await apiClient.post('/alerts/reminders/', event);
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
    });
};
