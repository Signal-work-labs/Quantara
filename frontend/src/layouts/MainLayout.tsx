import { useEffect, useState, type ReactNode } from "react"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings, ShieldCheck, Sun, User, UserCog, X } from "lucide-react"
import { KoshIcon } from "@/components/ui/kosh-icon"
import AlertsBell from "@/components/AlertsBell"
import ChatAssistant from "@/components/ChatAssistant"
import CommandPalette from "@/components/CommandPalette"
import StaleDataBanner, { DataFreshness, MarketStateBadge } from "@/components/StaleDataBanner"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Tip } from "@/components/ui/tooltip"
import { useAuth } from "@/context/AuthContext"
import { useUserProfile } from "@/hooks/useUserProfile"
import { useTheme } from "@/context/use-theme"
import { onPage, SECTIONS, sectionOf, type NavSection } from "@/layouts/nav"
import { cn } from "@/lib/utils"
import apiClient from "@/lib/api"

const PUBLIC_ROUTES = ["/login", "/register", "/request-access"]

/** The page's name for the visit count: its first path part, plus "/:id" for any page under it ("research/:id"). */
function pageName(path: string): string {
    const [first, ...rest] = path.toLowerCase().split("/").filter(Boolean)
    return first ? `${first}${rest.length ? "/:id" : ""}` : "home"
}
// Each sidebar group keeps its own icon colour, so the three areas are told apart at a glance.
const GROUP_COLOUR = { Market: "text-sec-market", Research: "text-sec-research", Wealth: "text-sec-wealth" } as const

/** The sidebar: six sections; the current one (or, in the phone drawer, every one) opens to show its pages. */
function SideNav({ path, labels, expandAll }: { path: string; labels: boolean; expandAll: boolean }) {
    const current = sectionOf(path)
    return (
        <nav className="flex-1 overflow-y-auto px-2 py-3 custom-scrollbar" aria-label="Main">
            <ul className="space-y-0.5">
                {SECTIONS.map((s, i) => {
                    const active = s === current
                    const group = labels && s.group !== SECTIONS[i - 1]?.group ? s.group : null
                    // the current section opens to its pages; collapsed, they show as icons under it
                    const open = s.pages.length > 1 && (active || (labels && expandAll))
                    const link = (
                        <Link to={s.href} aria-current={active && !open ? "page" : undefined}
                            className={cn("relative flex items-center gap-3 rounded-md px-2 py-2 text-sm transition-colors",
                                active ? "bg-accent font-bold text-accent-foreground before:absolute before:inset-y-1.5 before:-left-2 before:w-1 before:rounded-r before:bg-primary"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                !labels && "justify-center")}>
                            {/* only the current section's icon takes its colour; the rest stay plain */}
                            <s.icon className={cn("size-[18px] shrink-0", active && GROUP_COLOUR[s.group])} aria-hidden="true" />
                            {labels ? s.name : <span className="sr-only">{s.name}</span>}
                        </Link>
                    )
                    return (
                        <li key={s.name}>
                            {group && <p className={cn("px-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground", i > 0 && "pt-4")}>{group}</p>}
                            {labels ? link : <Tip label={s.name} side="right">{link}</Tip>}
                            {open && (
                                <ul className={cn("mb-2 mt-0.5 space-y-0.5", labels ? "ml-[19px] border-l border-border pl-3" : "border-t border-border pt-1")}>
                                    {s.pages.map(p => {
                                        const here = onPage(p.href, path) || (p === s.pages[0] && s.also?.some(a => onPage(a, path)))
                                        const sub = (
                                            <Link to={p.href} aria-current={here ? "page" : undefined}
                                                className={cn("relative flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] transition-colors hover:bg-muted",
                                                    // the current page: a green bar only, no fill
                                                    here ? "font-semibold text-foreground before:absolute before:inset-y-1 before:w-0.5 before:rounded before:bg-primary"
                                                        : "text-muted-foreground hover:text-foreground",
                                                    here && (labels ? "before:-left-[13px]" : "before:-left-2"),
                                                    !labels && "justify-center")}>
                                                <p.icon className={cn("size-4 shrink-0", here && "text-primary")} aria-hidden="true" />
                                                {labels ? p.name : <span className="sr-only">{p.name}</span>}
                                            </Link>
                                        )
                                        return <li key={p.href}>{labels ? sub : <Tip label={p.name} side="right">{sub}</Tip>}</li>
                                    })}
                                </ul>
                            )}
                        </li>
                    )
                })}
            </ul>
        </nav>
    )
}

/** Phones: the section's other pages as a scrollable row at the top of the page. */
function SectionLinks({ section, path }: { section: NavSection | undefined; path: string }) {
    if (!section || section.pages.length < 2) return null
    return (
        <nav aria-label={`${section.name} pages`} className="md:hidden border-b border-border bg-card/60">
            <ul className="fade-x flex gap-1 overflow-x-auto px-3 py-2 [scrollbar-width:none]">
                {section.pages.map(p => {
                    const here = onPage(p.href, path)
                    return (
                        <li key={p.href} className="shrink-0">
                            <Link to={p.href} aria-current={here ? "page" : undefined}
                                className={cn("block rounded-full border px-3 py-1.5 text-[13px]",
                                    here ? "border-primary bg-primary font-semibold text-primary-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                                {p.name}
                            </Link>
                        </li>
                    )
                })}
            </ul>
        </nav>
    )
}

/** Phones: the five main sections, always one tap away. */
function TabBar({ path }: { path: string }) {
    const current = sectionOf(path)
    return (
        <nav aria-label="Sections" className="md:hidden fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
            <ul className="grid grid-cols-5">
                {SECTIONS.filter(s => s.tab).map(s => (
                    <li key={s.name}>
                        <Link to={s.href} aria-current={s === current ? "page" : undefined}
                            className={cn("relative flex flex-col items-center gap-0.5 py-2 text-[11px]", s === current
                                ? "font-semibold text-foreground before:absolute before:inset-x-5 before:top-0 before:h-0.5 before:rounded-b before:bg-primary" : "text-muted-foreground")}>
                            <s.icon className={cn("size-5", s === current && GROUP_COLOUR[s.group])} aria-hidden="true" />{s.name}
                        </Link>
                    </li>
                ))}
            </ul>
        </nav>
    )
}

export default function MainLayout({ children }: { children: ReactNode }) {
    const { theme, setTheme } = useTheme()
    const { user, logout } = useAuth()
    const { data: profile } = useUserProfile()
    const location = useLocation()
    const navigate = useNavigate()
    const path = location.pathname
    const [sidebarOpen, setSidebarOpen] = useState(true)
    // Phones get an off-canvas drawer instead; it closes whenever the route changes
    const [mobileNavOpen, setMobileNavOpen] = useState(false)
    const [navPath, setNavPath] = useState(path)
    if (navPath !== path) {
        setNavPath(path)
        setMobileNavOpen(false)
    }
    const [commandOpen, setCommandOpen] = useState(false)
    const [chatOpen, setChatOpen] = useState(false)
    const labels = sidebarOpen || mobileNavOpen

    // Counts which pages get opened (the admin page shows it); a failed count is never the user's problem
    const signedIn = !!user && !PUBLIC_ROUTES.includes(path)
    useEffect(() => {
        if (signedIn) apiClient.post("/usage/view", { page: pageName(path) }).catch(() => {})
    }, [path, signedIn])

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault()
                setCommandOpen(prev => !prev)
            }
        }
        window.addEventListener("keydown", handleKeyDown)
        return () => window.removeEventListener("keydown", handleKeyDown)
    }, [])

    if (PUBLIC_ROUTES.includes(path)) {
        return (
            <div className="min-h-screen bg-background text-foreground flex flex-col font-sans">
                <main className="flex-1 overflow-y-auto bg-background relative flex flex-col custom-scrollbar">
                    <div className="flex-1 flex flex-col">{children}</div>
                </main>
            </div>
        )
    }

    // Viewport-height shell: sidebar and header stay put, only <main> scrolls
    return (
        <div className="h-dvh bg-background text-foreground flex overflow-hidden">
            {mobileNavOpen && <div className="fixed inset-0 z-30 bg-black/60 md:hidden" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />}
            {/* Sidebar: drawer on phones, collapsible column from md up */}
            <aside className={cn(
                "bg-card border-r border-border transition-all duration-300 flex flex-col shrink-0",
                "fixed inset-y-0 left-0 z-40 w-64 md:static md:z-auto md:translate-x-0",
                mobileNavOpen ? "translate-x-0" : "-translate-x-full",
                sidebarOpen ? "md:w-60" : "md:w-16",
            )}>
                <div className={cn("h-14 flex items-center gap-2.5 border-b border-border px-4 shrink-0", !labels && "md:justify-center md:px-0")}>
                    <ShieldCheck className="size-6 text-brand shrink-0" aria-hidden="true" />
                    {labels && <Link to="/" className="font-brand font-semibold text-[17px] tracking-tight">Quantara</Link>}
                    {mobileNavOpen && (
                        <Button variant="ghost" size="icon-sm" className="ml-auto md:hidden" onClick={() => setMobileNavOpen(false)} aria-label="Close menu"><X /></Button>
                    )}
                </div>
                <SideNav path={path} labels={labels} expandAll={mobileNavOpen} />
                <div className="hidden md:block border-t border-border p-2">
                    <Button variant="ghost" size="sm" onClick={() => setSidebarOpen(!sidebarOpen)} className={cn("w-full", sidebarOpen ? "justify-start" : "justify-center px-0")}
                        aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}>
                        {sidebarOpen ? <><PanelLeftClose />Collapse</> : <PanelLeftOpen />}
                    </Button>
                </div>
            </aside>

            <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
                <header className="h-14 bg-card border-b border-border flex items-center gap-2 px-3 md:px-6 shrink-0 z-10">
                    <Button variant="ghost" size="icon" onClick={() => setMobileNavOpen(true)} className="md:hidden shrink-0" aria-label="Open navigation"><Menu /></Button>
                    <button type="button" onClick={() => setCommandOpen(true)}
                        className="group flex h-9 w-full max-w-xl min-w-0 items-center gap-2.5 rounded-md border border-border bg-muted/40 px-3 text-left text-sm text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <Search className="size-4 shrink-0 group-hover:text-primary" aria-hidden="true" />
                        <span className="flex-1 truncate">Search stocks, ETFs and funds…</span>
                        <kbd className="hidden sm:inline-flex h-5 items-center rounded border border-border bg-background px-1.5 font-mono text-[11px] text-muted-foreground">⌘K</kbd>
                    </button>
                    <div className="ml-auto flex items-center gap-1 md:gap-2 shrink-0">
                        <MarketStateBadge />
                        <DataFreshness />
                        <Tip label="Ask Kosh, the research assistant, about any stock, fund or your portfolio">
                            <Button variant="outline" size="sm" onClick={() => setChatOpen(true)} aria-label="Open Kosh, the research assistant" className="gap-1.5">
                                <KoshIcon /><span className="hidden sm:inline">Ask Kosh</span>
                            </Button>
                        </Tip>
                        <Tip label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}>
                            <Button variant="ghost" size="icon" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className="hidden sm:inline-flex" aria-label="Switch light or dark theme">
                                {theme === "dark" ? <Sun /> : <Moon />}
                            </Button>
                        </Tip>
                        <AlertsBell />
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button type="button" aria-label="Account menu" className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                    <Avatar className="size-8 border border-primary/20">
                                        <AvatarFallback className="bg-primary/10 text-sm font-semibold uppercase text-primary">{user?.email?.[0] || "U"}</AvatarFallback>
                                    </Avatar>
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-60">
                                <DropdownMenuLabel className="font-normal">
                                    <p className="truncate text-sm font-medium text-foreground">{user?.email}</p>
                                    <p className="text-xs text-muted-foreground">{user?.risk_level ? `${user.risk_level} risk profile` : "Risk profile not set"}</p>
                                </DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem asChild><Link to="/account"><User className="mr-2 size-4" />Account</Link></DropdownMenuItem>
                                <DropdownMenuItem asChild><Link to="/settings"><Settings className="mr-2 size-4" />Settings</Link></DropdownMenuItem>
                                {profile?.is_admin && <DropdownMenuItem asChild><Link to="/admin"><UserCog className="mr-2 size-4" />Admin</Link></DropdownMenuItem>}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={() => { logout(); navigate("/login") }} className="text-destructive focus:bg-destructive/10 focus:text-destructive">
                                    <LogOut className="mr-2 size-4" />Sign out
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </header>

                {user?.is_demo && (
                    <div role="status" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border bg-primary/10 px-4 py-2 text-center text-sm">
                        <span><span className="sm:hidden">Demo: sample investor, changes off.</span><span className="hidden sm:inline">You’re looking at the demo: a made-up investor with sample holdings. Changes are turned off.</span></span>
                        <button type="button" className="font-medium text-primary hover:underline" onClick={() => { logout(); navigate("/login") }}>
                            Sign in to use your own
                        </button>
                    </div>
                )}
                <StaleDataBanner />
                <SectionLinks section={sectionOf(path)} path={path} />

                <main className="flex-1 overflow-y-auto bg-background/50 relative flex flex-col custom-scrollbar">
                    <div className="flex-1">{children}</div>
                    <footer className="mt-auto shrink-0 border-t border-border bg-card/30 px-6 py-2.5 pb-[calc(0.625rem+4rem)] md:pb-2.5">
                        <p className="text-center text-[11px] text-muted-foreground">For research and information only, not investment advice. Scores and projections are model estimates from data that may be delayed or incomplete. Past performance does not predict future returns.</p>
                    </footer>
                </main>
            </div>
            <TabBar path={path} />
            <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
            <ChatAssistant open={chatOpen} onOpenChange={setChatOpen} />
            {!chatOpen && (
                <Tip label="Ask Kosh, the research assistant">
                    <Button onClick={() => setChatOpen(true)} aria-label="Ask Kosh"
                        className="fixed z-40 hidden md:inline-flex bottom-6 right-6 size-12 rounded-full p-0 shadow-lg">
                        <KoshIcon className="size-6" />
                    </Button>
                </Tip>
            )}
        </div>
    )
}
