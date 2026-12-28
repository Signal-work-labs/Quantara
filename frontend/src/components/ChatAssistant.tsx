import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { useLocation } from "react-router-dom"
import { Mic, Send, Share2, X } from "lucide-react"
import apiClient, { postStream } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/feedback"
import PremiumNote from "@/components/PremiumNote"
import { useFeature } from "@/hooks/useUserProfile"
import { Input, Textarea } from "@/components/ui/field"
import { cn } from "@/lib/utils"
import { KoshIcon } from "@/components/ui/kosh-icon"
import MiniPriceChart from "@/components/MiniPriceChart"
import { CONTINUE_EVENT, type ContinueDetail } from "@/lib/chat"

interface Message {
    role: "user" | "assistant"
    content: string
    tickers?: string[]  // stocks the answer looked up, charted under it
}

/** The stream ends with a record separator and {"tickers": [...]}; split it off the text. */
const TRAILER = "\x1e"
function splitReply(raw: string): Message {
    const [content, trailer] = raw.split(TRAILER)
    let tickers: string[] = []
    try { tickers = trailer ? JSON.parse(trailer).tickers ?? [] : [] } catch { /* trailer still arriving */ }
    return { role: "assistant", content, tickers }
}

/** Ticker of the stock page the user is on (/research/:t or /risk/:t), if any. */
const tickerFromPath = (path: string) => path.match(/^\/(?:research|risk)\/([^/]+)/)?.[1]?.toUpperCase()

/** **bold** spans inside one line, as React nodes (no HTML injection). */
const inline = (text: string) =>
    text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
        part.startsWith("**") && part.endsWith("**")
            ? <strong key={i} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>
            : <Fragment key={i}>{part}</Fragment>
    )

/** The assistant answers with paragraphs, "- " bullets and **bold** only (see the backend prompt). */
export function Formatted({ text }: { text: string }) {
    const blocks: ReactNode[] = []
    let bullets: string[] = []
    const flush = () => {
        if (bullets.length) blocks.push(<ul key={blocks.length} className="list-disc pl-4 space-y-1">{bullets.map((b, i) => <li key={i}>{inline(b)}</li>)}</ul>)
        bullets = []
    }
    for (const raw of text.split("\n")) {
        const line = raw.trim()
        const bullet = line.match(/^(?:[-*•]|\d+\.)\s+(.*)/)
        if (bullet) { bullets.push(bullet[1]); continue }
        flush()
        if (line) blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ""))}</p>)
    }
    flush()
    return <div className="space-y-2">{blocks}</div>
}

interface Recognition {
    lang: string
    interimResults: boolean
    onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
    onend: (() => void) | null
    start: () => void
    stop: () => void
}
type SpeechWindow = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
const speechApi = () => (window as unknown as SpeechWindow).SpeechRecognition ?? (window as unknown as SpeechWindow).webkitSpeechRecognition

/** Kosh, the research assistant panel; opened from the header's Ask Kosh button. */
export default function ChatAssistant({ open, onOpenChange: setOpen }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const locked = useFeature("kosh") === false
    const [listening, setListening] = useState(false)
    const recognitionRef = useRef<Recognition | null>(null)
    const [share, setShare] = useState<"idle" | "confirm" | "busy" | { token: string }>("idle")
    const [shareError, setShareError] = useState(false)
    const [messages, setMessages] = useState<Message[]>([])
    const savedToken = useRef<string | null>(null) // every chat is kept (privately) under this token
    const [draft, setDraft] = useState("")
    const ticker = tickerFromPath(useLocation().pathname)
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const endRef = useRef<HTMLDivElement>(null)
    const lastRef = useRef<HTMLDivElement>(null)

    const [pending, setPending] = useState(false)
    const [error, setError] = useState<string | null>(null)

    /** Keep the chat for its owner after each answer; only they can open it unless they share it. */
    const save = async (all: Message[]) => {
        const body = { messages: all.slice(-30) } // the server keeps the last 30, like a conversation
        try {
            if (savedToken.current) {
                await apiClient.put(`/chat/saved/${savedToken.current}`, body)
            } else {
                savedToken.current = (await apiClient.post<{ token: string }>("/chat/saved", body)).data.token
            }
        } catch {
            savedToken.current = null // deleted elsewhere, or a hiccup: the next answer starts a fresh copy
        }
    }

    /** Stream the reply into a new assistant message as it is written. */
    const ask = async (history: Message[]) => {
        setPending(true)
        setError(null)
        let started = false
        let raw = ""
        try {
            // the server caps a conversation at 30 messages
            await postStream("/chat/stream", { messages: history.slice(-20), ticker }, chunk => {
                const first = !started // read now: the state updater below may run later
                started = true
                raw += chunk
                const reply = splitReply(raw)
                setMessages(m => first ? [...m, reply] : [...m.slice(0, -1), reply])
            })
            if (started) void save([...history, splitReply(raw)])
        } catch (e) {
            setError(e instanceof Error ? e.message : "The assistant couldn't answer.")
        } finally {
            setPending(false)
        }
    }

    useEffect(() => {
        const onContinue = (e: Event) => {
            const { messages: saved, token } = (e as CustomEvent<ContinueDetail>).detail
            setMessages(saved)
            savedToken.current = token
            setError(null)
            setShare("idle")
            setOpen(true)
        }
        window.addEventListener(CONTINUE_EVENT, onContinue)
        return () => window.removeEventListener(CONTINUE_EVENT, onContinue)
    }, [setOpen])

    useEffect(() => { if (open) inputRef.current?.focus() }, [open])
    useEffect(() => () => recognitionRef.current?.stop(), [])

    const toggleVoice = () => {
        if (listening) { recognitionRef.current?.stop(); return }
        const Api = speechApi()
        if (!Api) return
        const recognition = new Api()
        recognition.lang = "en-IN"
        recognition.interimResults = false
        recognition.onresult = e => {
            const heard = e.results[0][0].transcript
            setDraft(d => (d ? `${d} ${heard}` : heard))
        }
        recognition.onend = () => setListening(false)
        recognitionRef.current = recognition
        setListening(true)
        recognition.start()
    }

    const createShare = async () => {
        setShare("busy")
        setShareError(false)
        try {
            const { data } = await apiClient.post<{ token: string }>("/chat/share", {
                messages: messages.slice(-30), listed: true, token: savedToken.current,
            })
            savedToken.current = data.token
            setShare({ token: data.token })
        } catch {
            setShareError(true)
            setShare("idle")
        }
    }
    const stopSharing = async (token: string) => {
        try {
            // Unshared, not deleted: it stays in the owner's own chats
            await apiClient.post("/chat/share", { messages: messages.slice(-30), listed: false, token })
            setShare("idle")
        } catch {
            setShareError(true)
        }
    }
    const shareUrl = typeof share === "object" ? `${window.location.origin}/shared/${share.token}` : ""
    // A new answer opens at its first line (once, not on every streamed chunk); anything else at the bottom
    const lastRole = messages.at(-1)?.role
    useEffect(() => {
        if (lastRole === "assistant") lastRef.current?.scrollIntoView({ block: "start" })
        else endRef.current?.scrollIntoView({ block: "end" })
    }, [messages.length, lastRole, pending])

    const send = (text: string) => {
        const content = text.trim()
        if (!content || pending) return
        const history = [...messages, { role: "user" as const, content }]
        setMessages(history)
        setDraft("")
        void ask(history)
    }
    const retry = () => {
        // A reply cut off mid-stream is dropped and asked for again
        const history = lastRole === "assistant" ? messages.slice(0, -1) : messages
        setMessages(history)
        void ask(history)
    }
    const onSubmit = (e: FormEvent) => { e.preventDefault(); send(draft) }

    const suggestions = ticker
        ? [`Should I buy ${ticker}?`, "Explain the charts on this page", `What are the biggest risks for ${ticker}?`]
        : ["How risky is my watchlist?", "Explain what the risk score measures", "Find me Tata Motors"]

    if (!open) return null

    return (
        <section
            role="dialog"
            aria-label="Kosh, research assistant"
            onKeyDown={e => e.key === "Escape" && setOpen(false)}
            className="fixed z-50 inset-0 sm:inset-auto sm:bottom-5 sm:right-5 sm:w-[400px] sm:h-[min(600px,calc(100dvh-2.5rem))] flex flex-col bg-card border border-border sm:rounded-lg shadow-2xl"
        >
            <header className="flex items-center justify-between gap-2 px-4 h-12 border-b border-border shrink-0">
                <div className="flex min-w-0 items-center gap-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"><KoshIcon className="size-[18px]" /></span>
                    <div className="min-w-0">
                        <h2 className="text-sm font-semibold text-foreground">Kosh</h2>
                        <p className="text-[11px] text-muted-foreground truncate">{ticker ? `Research assistant · looking at ${ticker}` : "Research assistant"}</p>
                    </div>
                </div>
                <div className="flex items-center gap-1">
                    {messages.length > 0 && !pending && share === "idle" && (
                        <Button variant="ghost" size="icon" className="size-8" onClick={() => setShare("confirm")} aria-label="Share this chat">
                            <Share2 className="size-4" />
                        </Button>
                    )}
                    {messages.length > 0 && (
                        <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setMessages([]); setError(null); setShare("idle"); savedToken.current = null }} disabled={pending}>
                            New chat
                        </Button>
                    )}
                    <Button variant="ghost" size="icon" className="size-8" onClick={() => setOpen(false)} aria-label="Close assistant">
                        <X className="size-4" />
                    </Button>
                </div>
            </header>

            {locked && <div className="flex-1 p-4"><PremiumNote what="Kosh" /></div>}
            {!locked && <>
            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 text-sm leading-relaxed" aria-live="polite">
                {messages.length === 0 && (
                    <div className="space-y-3">
                        <p className="text-muted-foreground">
                            I'm Kosh. Ask me about any stock, fund, chart or score, or your own portfolio and plans. I stick to investing and Quantara. Answers use Quantara's own data, and are research, not financial advice.
                        </p>
                        <div className="flex flex-col gap-2">
                            {suggestions.map(s => (
                                <Button key={s} variant="outline" onClick={() => send(s)} className="h-auto justify-start whitespace-normal py-2 text-left font-normal">
                                    {s}
                                </Button>
                            ))}
                        </div>
                    </div>
                )}
                {messages.map((m, i) => (
                    <div key={i} ref={i === messages.length - 1 ? lastRef : undefined} className={cn("flex scroll-mt-3", m.role === "user" ? "justify-end" : "justify-start")}>
                        <div className={cn(
                            "max-w-[88%] rounded-lg px-3 py-2",
                            m.role === "user" ? "bg-primary text-primary-foreground whitespace-pre-wrap" : "bg-muted/60 text-foreground/90"
                        )}>
                            {m.role === "user" ? m.content : <Formatted text={m.content} />}
                            {m.role === "assistant" && m.tickers?.map(t => <MiniPriceChart key={t} ticker={t} />)}
                        </div>
                    </div>
                ))}
                {pending && lastRole === "user" && (
                    <p className="text-muted-foreground text-xs animate-pulse" role="status">Looking at the data…</p>
                )}
                {error && (
                    <Notice tone="error" action={<Button variant="outline" size="xs" onClick={retry}>Retry</Button>}>{error}</Notice>
                )}
                <div ref={endRef} />
            </div>

            {shareError && <Notice tone="error" className="mx-3 mt-2">Sharing failed. Please try again.</Notice>}
            {(share === "confirm" || share === "busy") && (
                <div className="border-t border-border p-3 space-y-2 shrink-0 text-xs text-muted-foreground">
                    <p>
                        Other signed-in Quantara users will be able to read this chat, including anything about your holdings,
                        and find it in the chat gallery (your name isn't shown). It's never readable without signing in.
                    </p>
                    <div className="flex gap-2">
                        <Button size="xs" onClick={() => void createShare()} loading={share === "busy"}>Share with Quantara users</Button>
                        <Button size="xs" variant="ghost" onClick={() => setShare("idle")} disabled={share === "busy"}>Cancel</Button>
                    </div>
                </div>
            )}
            {typeof share === "object" && (
                <div className="border-t border-border p-3 space-y-2 shrink-0 text-xs text-muted-foreground">
                    <Input readOnly aria-label="Share link" value={shareUrl} onFocus={e => e.target.select()} className="h-8 font-mono text-xs" />
                    <div className="flex gap-2">
                        <Button size="xs" onClick={() => void navigator.clipboard?.writeText(shareUrl)}>Copy link</Button>
                        <Button size="xs" variant="ghost" onClick={() => void stopSharing(share.token)}>Stop sharing</Button>
                    </div>
                </div>
            )}

            <form onSubmit={onSubmit} className="border-t border-border p-3 flex items-end gap-2 shrink-0">
                <label htmlFor="assistant-input" className="sr-only">Message</label>
                <Textarea
                    id="assistant-input"
                    ref={inputRef}
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(draft) }
                    }}
                    rows={1}
                    maxLength={4000}
                    placeholder={ticker ? `Ask about ${ticker}…` : "Ask about a stock or chart…"}
                    className="min-h-9 max-h-32 flex-1 resize-none"
                />
                {speechApi() && (
                    <Button type="button" variant={listening ? "default" : "ghost"} size="icon" className="size-9 shrink-0" onClick={toggleVoice} aria-pressed={listening} aria-label={listening ? "Stop voice input" : "Start voice input"}>
                        <Mic className="size-4" />
                    </Button>
                )}
                <Button type="submit" size="icon" className="size-9 shrink-0" disabled={!draft.trim() || pending} aria-label="Send">
                    <Send aria-hidden="true" />
                </Button>
            </form>
            </>}
        </section>
    )
}
