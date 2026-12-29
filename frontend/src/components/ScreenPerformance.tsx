import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { TrendingUp } from "lucide-react"
import apiClient from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Change } from "@/components/ui/data"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Notice, SkeletonRows } from "@/components/ui/feedback"
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table"

interface Performance {
    since: string
    stocks: { ticker: string; name: string | null; price_then: number; price_now: number; return_pct: number }[]
    average_return_pct: number | null
    nifty_return_pct: number | null
}

/** How a saved screen's stocks, as it showed them when saved, have done since: a forward record, not a backtest. */
export default function ScreenPerformance({ id, name, since }: { id: number; name: string; since: string }) {
    const [open, setOpen] = useState(false)
    const { data, isLoading, isError } = useQuery({
        queryKey: ["screenPerformance", id, since],
        enabled: open,
        queryFn: async () => (await apiClient.get<Performance>(`/screens/${id}/performance`)).data,
    })
    const day = new Date(since).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="size-6" aria-label={`How ${name} has done`}><TrendingUp aria-hidden="true" /></Button>
            </DialogTrigger>
            <DialogContent className="max-w-xl">
                <DialogHeader>
                    <DialogTitle>{name}: since {day}</DialogTitle>
                    <DialogDescription>
                        The stocks this screen showed when you saved it, at that day's prices, against today's. Equal amounts in each;
                        dividends left out. Save the screen again to start a new record.
                    </DialogDescription>
                </DialogHeader>
                {isLoading && <SkeletonRows rows={4} />}
                {isError && <Notice tone="error">Couldn't load this screen's record.</Notice>}
                {data && (
                    <div className="space-y-3">
                        <dl className="grid grid-cols-2 gap-3 text-sm">
                            <div><dt className="text-muted-foreground">Screen's stocks</dt><dd className="text-lg font-semibold">{data.average_return_pct == null ? "—" : <Change value={data.average_return_pct} />}</dd></div>
                            <div><dt className="text-muted-foreground">Nifty 50</dt><dd className="text-lg font-semibold">{data.nifty_return_pct == null ? "—" : <Change value={data.nifty_return_pct} />}</dd></div>
                        </dl>
                        <div className="max-h-72 overflow-y-auto">
                            <Table>
                                <THead><Tr><Th>Stock</Th><Th numeric>Then</Th><Th numeric>Now</Th><Th numeric>Change</Th></Tr></THead>
                                <TBody>
                                    {data.stocks.map(s => (
                                        <Tr key={s.ticker}>
                                            <Td>{s.name ?? s.ticker}</Td>
                                            <Td numeric className="text-muted-foreground">{s.price_then.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</Td>
                                            <Td numeric className="text-muted-foreground">{s.price_now.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</Td>
                                            <Td numeric><Change value={s.return_pct} /></Td>
                                        </Tr>
                                    ))}
                                </TBody>
                            </Table>
                        </div>
                        <p className="text-xs text-muted-foreground">Past moves, not a forecast. Research and learning, not financial advice.</p>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    )
}
