// Authenticated shell. From 360 px up: below md the sidebar is a drawer behind a menu button; md shows an icon rail;
// lg and up the full sidebar, which can be collapsed to the rail (and is remembered). The header is sticky, with the
// search palette (Ctrl+K, or the search button on a phone), notifications and the account menu.
import { Command, Menu, PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'

import { Button } from '../components/ui/Button.jsx'
import { PageSkeleton } from '../components/ui/Skeleton.jsx'
import { useSession } from '../context/useSession.js'
import { NotificationsBell } from '../features/notifications/NotificationsPanel.jsx'
import { cn } from '../lib/utils.js'
import { BREADCRUMB_ITEMS } from './navItems.js'
import { preloadOnIdle, preloadOverlays } from './preloadOverlays.js'
import { NavLinks } from './ShellNav.jsx'
import { ProfileTrigger, ThemeToggle } from './ShellParts.jsx'
import { readCollapsed, warmUp, writeCollapsed } from './shellState.js'

// The Radix overlays are a lazy chunk, requested early (preloadOverlays.js) so a first tap doesn't wait for it.
// The search palette (and its icons and query code) is fetched the first time someone opens it, not on the first load.
const GlobalSearch = lazy(() => import('../components/GlobalSearch.jsx'))
const MobileNav = lazy(() => preloadOverlays().then((m) => ({ default: m.MobileNav })))
const ProfileMenu = lazy(() => preloadOverlays().then((m) => ({ default: m.ProfileMenu })))
const NotificationsMenu = lazy(() => preloadOverlays().then((m) => ({ default: m.NotificationsMenu })))

export default function AppLayout() {
  const { user, isAuthenticated, logout } = useSession()
  const location = useLocation()

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(readCollapsed)
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [searchWasOpened, setSearchWasOpened] = useState(false)
  if (isSearchOpen && !searchWasOpened) setSearchWasOpened(true)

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
              {...warmUp}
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

      {searchWasOpened && (
        <Suspense fallback={null}>
          <GlobalSearch isOpen={isSearchOpen} onClose={() => setIsSearchOpen(false)} />
        </Suspense>
      )}
    </div>
  )
}
