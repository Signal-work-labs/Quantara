import { lazy, Suspense } from "react"
import { BrowserRouter as Router, Routes, Route, Navigate, Link } from "react-router-dom"
import { EmptyState, Skeleton } from "@/components/ui/feedback"
import { ThemeProvider } from "@/context/ThemeProvider"
import { AuthProvider } from "@/context/AuthContext"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import TickerGate from "@/components/TickerGate"
import MainLayout from "@/layouts/MainLayout"
import ProtectedRoute, { GuestRoute } from "@/components/ProtectedRoute"
import RouteErrorBoundary from "@/components/ErrorBoundary"

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

const Dashboard = lazy(() => import("@/pages/Dashboard"))
const ResearchJournal = lazy(() => import("@/pages/ResearchJournal"))
const ResearchExplorer = lazy(() => import("@/pages/ResearchExplorer"))
const StockDetail = lazy(() => import("@/pages/StockDetail"))
const Signals = lazy(() => import("@/pages/Signals"))
const Risk = lazy(() => import("@/pages/Risk"))
const Simulation = lazy(() => import("@/pages/Simulation"))
const Portfolios = lazy(() => import("@/pages/Portfolios"))
const PortfolioDetail = lazy(() => import("@/pages/PortfolioDetail"))
const Compare = lazy(() => import("@/pages/Compare"))
const Login = lazy(() => import("@/pages/Login"))
const Register = lazy(() => import("@/pages/Register"))
const ResetPassword = lazy(() => import("@/pages/ResetPassword"))

const Markets = lazy(() => import("@/pages/Markets"))
const Filings = lazy(() => import("@/pages/Filings"))
const ChatGallery = lazy(() => import("@/pages/ChatGallery"))
const IndicesEtfs = lazy(() => import("@/pages/IndicesEtfs"))
const Funds = lazy(() => import("@/pages/Funds"))
const FundDetail = lazy(() => import("@/pages/FundDetail"))
const Concalls = lazy(() => import("@/pages/Concalls"))
const Deals = lazy(() => import("@/pages/Deals"))
const Events = lazy(() => import("@/pages/Events"))
const Ipos = lazy(() => import("@/pages/Ipos"))
const IpoDetail = lazy(() => import("@/pages/IpoDetail"))
const IpoFiling = lazy(() => import("@/pages/IpoFiling"))
const Calculators = lazy(() => import("@/pages/Calculators"))
const Plan = lazy(() => import("@/pages/Plan"))
const Protection = lazy(() => import("@/pages/Protection"))
// Development builds only: production never bundles the component gallery
const DesignSystem = import.meta.env.DEV ? lazy(() => import("@/pages/DesignSystem")) : null
const TaxHarvest = lazy(() => import("@/pages/TaxHarvest"))
const SharedChat = lazy(() => import("@/pages/SharedChat"))
const Settings = lazy(() => import("@/pages/Settings"))
const OAuthConsent = lazy(() => import("@/pages/OAuthConsent"))
const Account = lazy(() => import("@/pages/Account"))
const Setup = lazy(() => import("@/pages/Setup"))
const Admin = lazy(() => import("@/pages/Admin"))
const RequestAccess = lazy(() => import("@/pages/RequestAccess"))

// An address that matches no page (typed, or an old link) said nothing at all: a blank screen
function NotFound() {
  return (
    <div className="p-4 md:p-6 max-w-[1400px] mx-auto">
      <EmptyState title="There's no page here" action={<Link to="/" className="text-sm text-primary underline">Go to Home</Link>}>
        The address may be mistyped, or the page has moved.
      </EmptyState>
    </div>
  )
}

/** While a page's code loads: its header and a couple of sections as grey shapes, so nothing jumps when it arrives */
function PageSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-6 p-4 md:p-6" aria-busy="true" aria-label="Loading">
      <div className="space-y-2"><Skeleton className="h-8 w-56" /><Skeleton className="h-4 w-80 max-w-full" /></div>
      <Skeleton className="h-40" />
      <Skeleton className="h-64" />
    </div>
  )
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme="light" storageKey="quantara-ui-theme">
        <AuthProvider>
          <Router>
            <MainLayout>
              <RouteErrorBoundary>
              <Suspense fallback={<PageSkeleton />}>
                <Routes>
                  <Route path="/" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
                  <Route path="/journal" element={<ProtectedRoute><ResearchJournal /></ProtectedRoute>} />
                  <Route path="/journal/:entryId" element={<ProtectedRoute><ResearchJournal /></ProtectedRoute>} />
                  <Route path="/research" element={<ProtectedRoute><StockDetail /></ProtectedRoute>} />
                  <Route path="/research/:ticker" element={<ProtectedRoute><TickerGate><StockDetail /></TickerGate></ProtectedRoute>} />
                  <Route path="/explorer" element={<ProtectedRoute><ResearchExplorer /></ProtectedRoute>} />
                  <Route path="/signals" element={<ProtectedRoute><Signals /></ProtectedRoute>} />
                  <Route path="/risk" element={<ProtectedRoute><Risk /></ProtectedRoute>} />
                  <Route path="/risk/:ticker" element={<ProtectedRoute><TickerGate><Risk /></TickerGate></ProtectedRoute>} />
                  <Route path="/simulation" element={<ProtectedRoute><Simulation /></ProtectedRoute>} />
                  <Route path="/portfolios" element={<ProtectedRoute><Portfolios /></ProtectedRoute>} />
                  <Route path="/portfolios/:id" element={<ProtectedRoute><PortfolioDetail /></ProtectedRoute>} />
                  <Route path="/funds" element={<ProtectedRoute><Funds /></ProtectedRoute>} />
                  <Route path="/funds/:schemeCode" element={<ProtectedRoute><FundDetail /></ProtectedRoute>} />
                  <Route path="/compare" element={<ProtectedRoute><Compare /></ProtectedRoute>} />
                  <Route path="/markets" element={<ProtectedRoute><Markets /></ProtectedRoute>} />
                  <Route path="/events" element={<ProtectedRoute><Events /></ProtectedRoute>} />
                  <Route path="/ipos" element={<ProtectedRoute><Ipos /></ProtectedRoute>} />
                  <Route path="/ipos/filing/:id" element={<ProtectedRoute><IpoFiling /></ProtectedRoute>} />
                  <Route path="/ipos/:symbol" element={<ProtectedRoute><IpoDetail /></ProtectedRoute>} />
                  <Route path="/filings" element={<ProtectedRoute><Filings /></ProtectedRoute>} />
                  <Route path="/gallery" element={<ProtectedRoute><ChatGallery /></ProtectedRoute>} />
                  <Route path="/indices" element={<ProtectedRoute><IndicesEtfs /></ProtectedRoute>} />
                  <Route path="/concalls" element={<ProtectedRoute><Concalls /></ProtectedRoute>} />
                  <Route path="/deals" element={<ProtectedRoute><Deals /></ProtectedRoute>} />
                  <Route path="/calculators" element={<ProtectedRoute><Calculators /></ProtectedRoute>} />
                  <Route path="/plan" element={<ProtectedRoute><Plan /></ProtectedRoute>} />
                  <Route path="/insurance" element={<ProtectedRoute><Protection /></ProtectedRoute>} />
                  {DesignSystem && <Route path="/design" element={<ProtectedRoute><DesignSystem /></ProtectedRoute>} />}
                  <Route path="/tax" element={<ProtectedRoute><TaxHarvest /></ProtectedRoute>} />
                  <Route path="/shared/:token" element={<ProtectedRoute><SharedChat /></ProtectedRoute>} />
                  <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
                  <Route path="/oauth/consent" element={<ProtectedRoute><OAuthConsent /></ProtectedRoute>} />
                  <Route path="/account" element={<ProtectedRoute><Account /></ProtectedRoute>} />
                  <Route path="/setup" element={<ProtectedRoute><Setup /></ProtectedRoute>} />
                  <Route path="/login" element={<GuestRoute><Login /></GuestRoute>} />
                  <Route path="/register" element={<GuestRoute><Register /></GuestRoute>} />
                  <Route path="/request-access" element={<GuestRoute><RequestAccess /></GuestRoute>} />
                  <Route path="/admin" element={<ProtectedRoute><Admin /></ProtectedRoute>} />
                  <Route path="/reset-password" element={<ResetPassword />} />
                  <Route path="/chats" element={<Navigate to="/gallery" replace />} />{/* the sidebar calls it Chats */}
                  <Route path="*" element={<ProtectedRoute><NotFound /></ProtectedRoute>} />
                </Routes>
              </Suspense>
              </RouteErrorBoundary>
            </MainLayout>
          </Router>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

export default App
