import {
    BookOpen, Briefcase, Calculator, CalendarCheck, CalendarDays, ChartLine, FileText, FlaskConical, Gauge, GitCompareArrows, Globe, Handshake,
    LayoutDashboard, ListChecks, ListFilter, MessagesSquare, Mic, PiggyBank, Radar, Receipt, Rocket, Search, ShieldAlert, Umbrella, Wallet,
} from "lucide-react"
import type { ComponentType } from "react"

/** `icon` lets the collapsed sidebar show a section's pages too. */
export interface NavPage { name: string; href: string; icon: ComponentType<{ className?: string }> }
export interface NavSection {
    name: string
    /** Where the section's own link goes: its first page. */
    href: string
    icon: ComponentType<{ className?: string }>
    pages: NavPage[]
    /** Other paths that belong here, like a stock's page under Research. */
    also?: string[]
    /** Shown in the phone tab bar. */
    tab?: boolean
    /** The sidebar heading it sits under. */
    group: "Market" | "Research" | "Wealth"
}

// Six sections by what the user is doing, under three headings; each page belongs to exactly one.
export const SECTIONS: NavSection[] = [
    { name: "Home", href: "/", icon: LayoutDashboard, pages: [], tab: true, group: "Market" },
    {
        name: "Markets", href: "/markets", icon: Globe, tab: true, group: "Market", pages: [
            { name: "Overview", href: "/markets", icon: Gauge }, { name: "Events", href: "/events", icon: CalendarDays }, { name: "IPOs", href: "/ipos", icon: Rocket },
            { name: "Indices & ETFs", href: "/indices", icon: ChartLine }, { name: "Filings", href: "/filings", icon: FileText },
            { name: "Earnings calls", href: "/concalls", icon: Mic }, { name: "Bulk & block deals", href: "/deals", icon: Handshake },
        ],
    },
    {
        name: "Research", href: "/explorer", icon: Search, tab: true, group: "Research", also: ["/research"], pages: [
            { name: "Find stocks", href: "/explorer", icon: ListFilter }, { name: "Mutual funds", href: "/funds", icon: PiggyBank },
            { name: "Compare", href: "/compare", icon: GitCompareArrows }, { name: "Risk breakdown", href: "/risk", icon: ShieldAlert },
            { name: "Signals", href: "/signals", icon: Radar }, { name: "Research journal", href: "/journal", icon: BookOpen },
        ],
    },
    { name: "Chats", href: "/gallery", icon: MessagesSquare, pages: [], group: "Research" },
    {
        name: "Portfolio", href: "/portfolios", icon: Briefcase, tab: true, group: "Wealth", pages: [
            { name: "Portfolios", href: "/portfolios", icon: Wallet }, { name: "Simulation", href: "/simulation", icon: FlaskConical },
            { name: "Tax harvesting", href: "/tax", icon: Receipt },
        ],
    },
    {
        name: "Plan", href: "/plan", icon: ListChecks, tab: true, group: "Wealth", pages: [
            { name: "Monthly plan", href: "/plan", icon: CalendarCheck }, { name: "Insurance cover", href: "/insurance", icon: Umbrella },
            { name: "Calculators", href: "/calculators", icon: Calculator },
        ],
    },
]

/** Is `path` this page or one under it (/portfolios/3 is under /portfolios)? Home matches only itself. */
export const onPage = (href: string, path: string) => (href === "/" ? path === "/" : path === href || path.startsWith(href + "/"))

export const sectionOf = (path: string): NavSection | undefined =>
    SECTIONS.find(s => onPage(s.href, path) || s.pages.some(p => onPage(p.href, path)) || s.also?.some(a => onPage(a, path)))
