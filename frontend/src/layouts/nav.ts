import { Briefcase, Globe, LayoutDashboard, ListChecks, MessagesSquare, Search } from "lucide-react"
import type { ComponentType } from "react"

export interface NavPage { name: string; href: string }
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
            { name: "Overview", href: "/markets" }, { name: "Events", href: "/events" }, { name: "IPOs", href: "/ipos" }, { name: "Indices & ETFs", href: "/indices" },
            { name: "Filings", href: "/filings" }, { name: "Earnings calls", href: "/concalls" }, { name: "Bulk & block deals", href: "/deals" },
        ],
    },
    {
        name: "Research", href: "/explorer", icon: Search, tab: true, group: "Research", also: ["/research"], pages: [
            { name: "Find stocks", href: "/explorer" }, { name: "Mutual funds", href: "/funds" }, { name: "Compare", href: "/compare" }, { name: "Risk breakdown", href: "/risk" },
            { name: "Signals", href: "/signals" },
        ],
    },
    { name: "Chats", href: "/gallery", icon: MessagesSquare, pages: [], group: "Research" },
    {
        name: "Portfolio", href: "/portfolios", icon: Briefcase, tab: true, group: "Wealth", pages: [
            { name: "Portfolios", href: "/portfolios" }, { name: "Simulation", href: "/simulation" }, { name: "Tax harvesting", href: "/tax" },
        ],
    },
    {
        name: "Plan", href: "/plan", icon: ListChecks, tab: true, group: "Wealth", pages: [
            { name: "Monthly plan", href: "/plan" }, { name: "Insurance cover", href: "/insurance" }, { name: "Calculators", href: "/calculators" },
        ],
    },
]

/** Is `path` this page or one under it (/portfolios/3 is under /portfolios)? Home matches only itself. */
export const onPage = (href: string, path: string) => (href === "/" ? path === "/" : path === href || path.startsWith(href + "/"))

export const sectionOf = (path: string): NavSection | undefined =>
    SECTIONS.find(s => onPage(s.href, path) || s.pages.some(p => onPage(p.href, path)) || s.also?.some(a => onPage(a, path)))
