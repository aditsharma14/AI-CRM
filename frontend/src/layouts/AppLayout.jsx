// Authenticated shell. From 360 px up: below md the sidebar is a drawer behind a menu button; md shows an icon rail;
// lg and up the full sidebar, which can be collapsed to the rail (and is remembered). The header is sticky, with the
// search palette (Ctrl+K, or the search button on a phone), notifications and the account menu.
import {
  Building2,
  Calendar,
  ChevronsUpDown,
  Command,
  Flame,
  Kanban,
  LayoutDashboard,
  ListChecks,
  Menu,
  MessagesSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sun,
  Users,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'

import GlobalSearch from '../components/GlobalSearch.jsx'
import { Avatar } from '../components/ui/Avatar.jsx'
import { Button } from '../components/ui/Button.jsx'
import { PageSkeleton } from '../components/ui/Skeleton.jsx'
import { useSession } from '../context/SessionContext.jsx'
import { NotificationsBell } from '../features/notifications/NotificationsPanel.jsx'
import { cn } from '../lib/utils.js'
import { preloadOnIdle, preloadOverlays } from './preloadOverlays.js'

// The Radix overlays are a lazy chunk, requested early (preloadOverlays.js) so a first tap doesn't wait for it.
const MobileNav = lazy(() => preloadOverlays().then((m) => ({ default: m.MobileNav })))
const ProfileMenu = lazy(() => preloadOverlays().then((m) => ({ default: m.ProfileMenu })))
const NotificationsMenu = lazy(() => preloadOverlays().then((m) => ({ default: m.NotificationsMenu })))

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', end: true, icon: LayoutDashboard },
  { to: '/leads', label: 'Leads', icon: Flame },
  { to: '/contacts', label: 'Contacts', icon: Users },
  { to: '/companies', label: 'Companies', icon: Building2 },
  { to: '/deals', label: 'Pipeline', icon: Kanban },
  { to: '/tasks', label: 'Tasks', icon: ListChecks },
  { to: '/calendar', label: 'Calendar', icon: Calendar },
  // Shown to roles that may use AI (the page itself says so when the workspace has AI off).
  { to: '/chat', label: 'Chat', icon: MessagesSquare, needs: ['ai', 'use'] },
]

// Settings isn't in NAV_ITEMS (it's rendered as its own link below the main
// list, visible to every role), but the breadcrumb still needs to know its
// label — this is the one extra entry that covers it.
const SETTINGS_ITEM = { to: '/settings', label: 'Settings', icon: Settings }
const BREADCRUMB_ITEMS = [...NAV_ITEMS, SETTINGS_ITEM]

const SIDEBAR_KEY = 'sidebar-collapsed'

// Storage can throw (private windows, blocked site data); the shell works the same without it.
function readCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === '1'
  } catch {
    return false
  }
}
function writeCollapsed(value) {
  try {
    localStorage.setItem(SIDEBAR_KEY, value ? '1' : '0')
  } catch {
    // not remembered; fine
  }
}

// Anything that signals "someone is about to open an overlay": start the download now (a no-op once started).
const warmUp = { onPointerEnter: preloadOverlays, onTouchStart: preloadOverlays, onFocus: preloadOverlays }

/**
 * A small "is dark mode on" toggle. It reads/writes the same localStorage
 * key that index.html's inline script reads on first page load, so the
 * choice survives a refresh.
 */
function ThemeToggle() {
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'))

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark)
    try {
      localStorage.setItem('theme', isDark ? 'dark' : 'light')
    } catch {
      // not remembered; fine
    }
  }, [isDark])

  return (
    <Button variant="ghost" iconOnly onClick={() => setIsDark((v) => !v)} aria-label="Toggle color theme">
      {isDark ? <Sun size={18} strokeWidth={1.75} /> : <Moon size={18} strokeWidth={1.75} />}
    </Button>
  )
}

/** The avatar button that opens the account menu. Spreads its props so it can be a Radix trigger. */
function ProfileTrigger({ user, ...props }) {
  return (
    <button
      type="button"
      aria-label="Account menu"
      className="flex h-touch w-touch items-center justify-center rounded-full md:h-9 md:w-9"
      {...props}
    >
      <Avatar name={user?.name} decorative />
    </button>
  )
}

/**
 * The links, for the sidebar (`mode="sidebar"`: icons only on the rail, labels from lg unless collapsed) and for the
 * drawer (`mode="drawer"`: always labelled). Every link has an aria-label, since a rail hides the text.
 */
function NavLinks({ mode, collapsed, user, onNavigate }) {
  const { can } = useSession()
  const inDrawer = mode === 'drawer'
  const linkClass = ({ isActive }) =>
    cn(
      'flex items-center gap-3 rounded-md py-2 text-sm',
      inDrawer ? 'min-h-touch px-3' : 'min-h-10',
      inDrawer ? '' : collapsed ? 'justify-center px-0' : 'justify-center px-0 lg:justify-start lg:px-3',
      isActive ? 'bg-primary-50 font-medium text-primary' : 'text-secondary hover:bg-text/5',
    )
  const labelClass = inDrawer ? '' : cn('hidden', !collapsed && 'lg:inline')

  return (
    <>
      {/* Organization display. There's one org per account today, so this is an honest label, not a fake
          multi-workspace switcher: it links straight to org settings. */}
      {user?.org && (
        <NavLink
          to="/settings"
          onClick={onNavigate}
          className={cn(
            'mx-3 mb-2 min-h-touch items-center justify-between rounded-md border border-border-strong px-3 py-2 text-sm md:min-h-0 hover:bg-text/[0.03]',
            inDrawer ? 'flex' : cn('hidden', !collapsed && 'lg:flex'),
          )}
        >
          <span className="truncate font-medium">{user.org.name}</span>
          <ChevronsUpDown size={14} strokeWidth={1.75} className="text-muted" />
        </NavLink>
      )}

      <nav aria-label="Main" className="flex flex-1 flex-col gap-1 px-3">
        {[...NAV_ITEMS.filter((item) => !item.needs || can(...item.needs)), SETTINGS_ITEM].map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            aria-label={item.label}
            title={inDrawer ? undefined : item.label}
            onClick={onNavigate}
            className={linkClass}
          >
            <item.icon size={18} strokeWidth={1.75} />
            <span className={labelClass}>{item.label}</span>
          </NavLink>
        ))}
      </nav>
    </>
  )
}

export default function AppLayout() {
  const { user, isAuthenticated, logout } = useSession()
  const location = useLocation()

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(readCollapsed)
  const [isSearchOpen, setIsSearchOpen] = useState(false)

  // The mobile drawer closes whenever the route changes, however it changed (a link, the search palette, the back
  // button). Adjusting state while rendering is React's own pattern for this; an effect would flash it open first.
  const [isNavOpen, setIsNavOpen] = useState(false)
  const [lastPath, setLastPath] = useState(location.pathname)
  if (lastPath !== location.pathname) {
    setLastPath(location.pathname)
    setIsNavOpen(false)
  }

  // If an overlay's trigger is tapped before its chunk has arrived, the real one mounts already open.
  const [tappedEarly, setTappedEarly] = useState(null)

  useEffect(() => preloadOnIdle(), [])

  // Global Ctrl+K / Cmd+K shortcut to open the command palette from anywhere.
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setIsSearchOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const toggleSidebar = () => {
    const next = !isSidebarCollapsed
    setIsSidebarCollapsed(next)
    writeCollapsed(next)
  }

  const currentPage = BREADCRUMB_ITEMS.find((item) =>
    item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
  )

  const profileTrigger = <ProfileTrigger user={user} {...warmUp} />
  const bell = <NotificationsBell {...warmUp} />

  return (
    <div className="flex min-h-screen">
      <aside
        className={cn(
          'sticky top-0 hidden h-screen shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-slow md:flex',
          isSidebarCollapsed ? 'w-16' : 'w-16 lg:w-64',
        )}
      >
        <div className="flex items-center justify-center px-4 py-4 lg:justify-start">
          <span
            className={cn('hidden font-serif text-lg font-semibold text-primary', !isSidebarCollapsed && 'lg:block')}
          >
            Nimbus CRM
          </span>
        </div>

        <NavLinks mode="sidebar" collapsed={isSidebarCollapsed} user={user} />

        <button
          type="button"
          onClick={toggleSidebar}
          className="m-3 hidden items-center justify-center rounded-md p-2 text-muted hover:bg-text/5 lg:flex"
          aria-label={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {isSidebarCollapsed ? (
            <PanelLeftOpen size={18} strokeWidth={1.75} />
          ) : (
            <PanelLeftClose size={18} strokeWidth={1.75} />
          )}
        </button>
      </aside>

      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-header flex items-center justify-between gap-2 border-b border-border bg-surface/90 px-4 py-2 backdrop-blur sm:px-6 sm:py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              iconOnly
              className="md:hidden"
              aria-label="Open menu"
              aria-expanded={isNavOpen}
              onClick={() => setIsNavOpen(true)}
              {...warmUp}
            >
              <Menu size={20} strokeWidth={1.75} />
            </Button>
            <p className="min-w-0 truncate text-sm text-muted">
              <span className="hidden sm:inline">
                Nimbus CRM <span className="mx-1.5">/</span>
              </span>
              <span className="font-medium text-text">{currentPage?.label ?? 'Dashboard'}</span>
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {/* An icon button like the theme toggle and the bell below sm; the outlined field with its label from sm. */}
            <button
              type="button"
              onClick={() => setIsSearchOpen(true)}
              aria-label="Search"
              className="flex h-touch w-touch items-center justify-center gap-2 rounded-md border border-transparent text-sm text-text hover:bg-text/5 sm:w-auto sm:border-border-strong sm:px-3 sm:text-muted sm:hover:bg-text/[0.03] md:h-9"
            >
              <Search size={16} strokeWidth={1.75} />
              <span className="hidden sm:inline">Search</span>
              <kbd
                aria-hidden="true"
                className="ml-2 hidden items-center gap-0.5 rounded border border-border-strong px-1 text-xs md:flex"
              >
                <Command size={11} strokeWidth={1.75} />
                <span className="before:content-['K']" />
              </kbd>
            </button>

            <ThemeToggle />

            {isAuthenticated ? (
              <>
                <Suspense fallback={<NotificationsBell onClick={() => setTappedEarly('notifications')} {...warmUp} />}>
                  <NotificationsMenu trigger={bell} defaultOpen={tappedEarly === 'notifications'} />
                </Suspense>

                <Suspense
                  fallback={<ProfileTrigger user={user} onClick={() => setTappedEarly('profile')} {...warmUp} />}
                >
                  <ProfileMenu
                    user={user}
                    onLogout={logout}
                    trigger={profileTrigger}
                    defaultOpen={tappedEarly === 'profile'}
                  />
                </Suspense>
              </>
            ) : (
              <>
                <Link
                  to="/login"
                  className="hidden min-h-touch items-center rounded-md px-3 py-1.5 text-sm text-secondary hover:bg-text/5 sm:inline-flex md:min-h-0"
                >
                  Log in
                </Link>
                <Link
                  to="/register"
                  className="inline-flex min-h-touch items-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-fg hover:opacity-90 md:min-h-0"
                >
                  Sign up
                </Link>
              </>
            )}
          </div>
        </header>

        {/* Pages are viewable without a session, but every real read/write
            needs one — this is the one honest place that says so. */}
        {!isAuthenticated && (
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border bg-accent-50 px-4 py-2 text-center text-sm text-accent">
            <span>You're browsing Nimbus CRM without an account — data won't load or save until you log in.</span>
            <Link
              to="/login"
              className="inline-flex min-h-touch min-w-touch items-center justify-center font-medium underline underline-offset-2 md:min-h-0 md:min-w-0"
            >
              Log in
            </Link>
            <Link
              to="/register"
              className="inline-flex min-h-touch min-w-touch items-center justify-center font-medium underline underline-offset-2 md:min-h-0 md:min-w-0"
            >
              Sign up
            </Link>
          </div>
        )}

        <main className="min-w-0 flex-1 p-4 sm:p-6">
          {/* Pages are lazy chunks (App.jsx): the shell stays put while one loads. */}
          <Suspense fallback={<PageSkeleton />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      {isNavOpen && (
        <Suspense fallback={null}>
          <MobileNav open={isNavOpen} onOpenChange={setIsNavOpen}>
            <NavLinks mode="drawer" user={user} onNavigate={() => setIsNavOpen(false)} />
          </MobileNav>
        </Suspense>
      )}

      <GlobalSearch isOpen={isSearchOpen} onClose={() => setIsSearchOpen(false)} />
    </div>
  )
}
