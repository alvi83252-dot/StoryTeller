import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react'
import {
  ArrowDownRight, ArrowLeft, ArrowRight, Bell, BookOpen, Check, ChevronDown, Clock3,
  Copy, Crown, DoorOpen, FileText, LogOut, Menu, MessageCircle,
  Palette, Plus, Send, Settings2, Sparkles, Timer, Trash2, Upload, Users, WandSparkles,
  X, Zap,
} from 'lucide-react'
import {
  createEmptyStore, createStoryRoom, draftKey, DRAWING_LIMIT, expireDueTurns,
  getActiveTurn, hashPassword, joinStoryRoom, makeId, makeSalt, notifyApproachingTurns, readStore, saveStoryDraft,
  skipTurn, submitContribution, writeStore, type ContributionMode, type LocalContribution, type LocalDraft,
  type LocalMember, type LocalNotification, type LocalRoom, type LocalRoomEvent, type LocalStore,
  type LocalTurn, type LocalUser, type TurnMode,
} from './lib/localStore'
import './App.css'

type Page = 'home' | 'stories' | 'create' | 'join' | 'profile' | 'settings'

const initialNow = Date.now()
const formatRemaining = (deadline: string, now: number) => {
  const ms = Math.max(0, new Date(deadline).getTime() - now)
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.floor((ms % 3_600_000) / 60_000)
  const seconds = Math.floor((ms % 60_000) / 1000)
  return hours ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

function Avatar({ user, size = 'normal' }: { user?: LocalUser | null; size?: 'small' | 'normal' | 'large' }) {
  return user?.avatarUrl
    ? <img className={`avatar avatar-${size}`} src={user.avatarUrl} alt={`${user.username}'s avatar`} />
    : <span className={`avatar avatar-${size} avatar-fallback`}>{user?.username?.slice(0, 1).toUpperCase() ?? '?'}</span>
}

export default function App() {
  const [initialStore] = useState(() => {
    try { return { data: readStore(), error: '' } }
    catch (cause) {
      return {
        data: createEmptyStore(),
        error: cause instanceof Error ? cause.message : 'Could not load this browser’s saved stories.',
      }
    }
  })
  const [data, setData] = useState<LocalStore>(initialStore.data)
  const [error, setError] = useState(initialStore.error)
  const [notice, setNotice] = useState('')
  const [page, setPage] = useState<Page>(() => new URLSearchParams(window.location.search).has('join') ? 'join' : 'home')
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null)
  const [mobileNav, setMobileNav] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [now, setNow] = useState(initialNow)
  const lastNotification = useRef<string | null>(null)

  const refreshStore = useCallback(() => {
    try { setData(readStore()); setError('') }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load this browser’s saved stories.') }
  }, [])

  useEffect(() => {
    const handleUpdate = () => refreshStore()
    window.addEventListener('storage', handleUpdate)
    window.addEventListener('fable-local-store-updated', handleUpdate)
    const timer = window.setInterval(() => {
      setNow(Date.now())
      try {
        const current = readStore()
        const expired = expireDueTurns(current)
        const approaching = notifyApproachingTurns(current)
        if (expired || approaching) writeStore(current)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not update expired turns.')
      }
    }, 1000)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('storage', handleUpdate)
      window.removeEventListener('fable-local-store-updated', handleUpdate)
    }
  }, [refreshStore])

  const persist = useCallback((mutate: (store: LocalStore) => void): boolean => {
    try {
      const next = readStore()
      mutate(next)
      writeStore(next)
      setData(next)
      setError('')
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save your changes in this browser.')
      return false
    }
  }, [])

  const currentUser = data.users.find((user) => user.id === data.currentUserId) ?? null
  const currentUserId = data.currentUserId
  const stories = currentUser
    ? data.rooms.filter((room) => room.members.some((member) => member.userId === currentUser.id && member.isActive))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    : []
  const currentNotifications = data.notifications.filter((item) => item.userId === currentUserId)
  const unreadCount = currentNotifications.filter((item) => !item.read).length

  useEffect(() => {
    if (!currentUserId) { lastNotification.current = null; return }
    const latest = currentNotifications[currentNotifications.length - 1]
    if (lastNotification.current === null) { lastNotification.current = latest?.id ?? ''; return }
    if (latest && latest.id !== lastNotification.current) {
      setNotice(latest.message)
      window.setTimeout(() => setNotice(''), 5000)
      lastNotification.current = latest.id
    }
  }, [currentUserId, currentNotifications])

  const changePage = (next: Page) => { setActiveRoomId(null); setPage(next); setMobileNav(false) }
  const openRoom = (id: string) => { setActiveRoomId(id); setMobileNav(false) }
  const markNotificationsRead = () => {
    if (!currentUser) return
    persist((store) => { store.notifications.filter((item) => item.userId === currentUser.id).forEach((item) => { item.read = true }) })
  }
  const signOut = () => { persist((store) => { store.currentUserId = null }); setActiveRoomId(null); setPage('home') }

  if (!currentUser) return <AuthScreen
    initialError={error}
    onError={setError}
    onLogin={(email, password) => {
      const user = data.users.find((item) => item.email.toLowerCase() === email.trim().toLowerCase())
      if (!user) throw new Error('No account was found with that email address.')
      return hashPassword(password, user.passwordSalt).then((hash) => {
        if (hash !== user.passwordHash) throw new Error('That password doesn’t match this account.')
        if (!persist((store) => { store.currentUserId = user.id })) throw new Error('Could not sign in using this browser’s saved data.')
      })
    }}
    onSignup={async (username, email, password) => {
      const normalizedEmail = email.trim().toLowerCase()
      if (data.users.some((user) => user.email.toLowerCase() === normalizedEmail)) throw new Error('An account already uses that email address.')
      if (data.users.some((user) => user.username.toLowerCase() === username.trim().toLowerCase())) throw new Error('That username is already taken.')
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(username.trim())) throw new Error('Use 3–24 letters, numbers, or underscores for your username.')
      const salt = makeSalt()
      const passwordHash = await hashPassword(password, salt)
      const user: LocalUser = {
        id: makeId(), username: username.trim(), email: normalizedEmail,
        passwordSalt: salt, passwordHash, avatarUrl: null, createdAt: new Date().toISOString(),
      }
      if (!persist((store) => { store.users.push(user); store.currentUserId = user.id })) throw new Error('Could not create an account in this browser’s storage.')
    }}
  />

  return <div className="app-shell">
    {mobileNav && <button className="nav-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
      <button className="brand" onClick={() => changePage('home')}><span className="brand-mark"><WandSparkles size={18} /></span><span>Fortune<span className="brand-period">.</span></span></button>
      <div className="workspace-label">YOUR SPACE</div>
      <nav className="primary-nav">
        <NavButton icon={<Zap size={17} />} label="Home" active={!activeRoomId && page === 'home'} onClick={() => changePage('home')} />
        <NavButton icon={<BookOpen size={17} />} label="My stories" active={!activeRoomId && page === 'stories'} onClick={() => changePage('stories')} count={stories.length || undefined} />
        <NavButton icon={<Plus size={17} />} label="Create a story" active={!activeRoomId && page === 'create'} onClick={() => changePage('create')} />
        <NavButton icon={<DoorOpen size={17} />} label="Join a story" active={!activeRoomId && page === 'join'} onClick={() => changePage('join')} />
      </nav>
      <div className="sidebar-section"><span className="workspace-label">YOUR STORIES</span><button className="tiny-action" onClick={() => changePage('create')} aria-label="Create a story"><Plus size={15} /></button></div>
      <div className="sidebar-stories">
        {stories.slice(0, 5).map((room) => <button key={room.id} className={`sidebar-story ${activeRoomId === room.id ? 'active' : ''}`} onClick={() => openRoom(room.id)}><span className="story-dot" />{room.title}</button>)}
        {!stories.length && <span className="sidebar-empty">Your next story starts here.</span>}
      </div>
      <div className="sidebar-bottom">
        <button className={`profile-shortcut ${!activeRoomId && page === 'profile' ? 'active' : ''}`} onClick={() => changePage('profile')}><Avatar user={currentUser} size="small" /><span className="profile-shortcut-copy"><strong>{currentUser.username}</strong><small>View your profile</small></span><ChevronDown size={15} /></button>
        <button className="sidebar-icon-button" onClick={() => changePage('settings')}><Settings2 size={17} /><span>Settings</span></button>
        <button className="sidebar-icon-button" onClick={signOut}><LogOut size={17} /><span>Log out</span></button>
      </div>
    </aside>

    <main className="main-panel">
      <header className="topbar">
        <button className="mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open menu"><Menu size={19} /></button>
        <div className="breadcrumb"><span>Fortune</span><span className="breadcrumb-slash">/</span><strong>{activeRoomId ? 'Story room' : pageLabel(page)}</strong></div>
        <div className="topbar-right"><span className="online-indicator"><i /> Saved on this device</span><button className="icon-button notification-button" aria-label="Notifications" onClick={() => { setNotificationsOpen((open) => !open); markNotificationsRead() }}><Bell size={18} />{unreadCount > 0 && <span className="notification-badge">{unreadCount}</span>}</button><button className="topbar-avatar" onClick={() => changePage('profile')}><Avatar user={currentUser} size="small" /></button></div>
        {notificationsOpen && <NotificationPopover items={currentNotifications} onClose={() => setNotificationsOpen(false)} />}
      </header>
      <div className="page-content">
        {error && <div className="alert alert-error"><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss error"><X size={15} /></button></div>}
        {notice && <div className="toast"><Bell size={16} /><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss notification"><X size={15} /></button></div>}
        {activeRoomId
          ? <StoryRoom key={activeRoomId} roomId={activeRoomId} store={data} currentUser={currentUser} now={now} persist={persist} onBack={() => setActiveRoomId(null)} onError={setError} />
          : page === 'home' || page === 'stories'
            ? <Dashboard username={currentUser.username} currentUserId={currentUser.id} stories={stories} store={data} now={now} onOpen={openRoom} onCreate={() => changePage('create')} onJoin={() => changePage('join')} onlyStories={page === 'stories'} />
            : page === 'create'
              ? <CreateStory userId={currentUser.id} onCreated={(roomId) => openRoom(roomId)} onError={setError} persist={persist} />
              : page === 'join'
                ? <JoinStory initialCode={new URLSearchParams(window.location.search).get('join') ?? ''} userId={currentUser.id} persist={persist} onJoined={(id) => { window.history.replaceState({}, '', window.location.pathname); openRoom(id) }} onError={setError} />
                : page === 'profile'
                  ? <ProfilePage user={currentUser} onUpdated={refreshStore} onError={setError} persist={persist} />
                  : <SettingsPage userId={currentUser.id} stories={stories} store={data} onError={setError} onSignOut={signOut} />}
      </div>
    </main>
  </div>
}

function NavButton({ icon, label, active, onClick, count }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void; count?: number }) {
  return <button className={`nav-button ${active ? 'nav-active' : ''}`} onClick={onClick}><span className="nav-icon">{icon}</span><span>{label}</span>{count !== undefined && <span className="nav-count">{count}</span>}</button>
}

function AuthScreen({ initialError, onError, onLogin, onSignup }: {
  initialError: string
  onError: (message: string) => void
  onLogin: (email: string, password: string) => Promise<void>
  onSignup: (username: string, email: string, password: string) => Promise<void>
}) {
  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [localError, setLocalError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setLocalError(''); onError(''); setMessage(''); setBusy(true)
    try {
      if (mode === 'login') await onLogin(email, password)
      else {
        await onSignup(username, email, password)
        setMessage('Your local account is ready. This account is saved only in this browser.')
      }
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : 'Could not create or sign in to this local account.')
    } finally { setBusy(false) }
  }
  return <div className="auth-page"><div className="auth-art"><div className="brand auth-brand"><span className="brand-mark"><WandSparkles size={18} /></span><span>Fortune<span className="brand-period">.</span></span></div><div className="art-copy"><span className="art-kicker"><Sparkles size={14} /> A LITTLE IMAGINATION GOES A LONG WAY</span><h1>Every great story<br />starts with <em>“what if?”</em></h1><p>Take turns. Pass the plot. See where your friends take it.</p><div className="floating-note note-one">✍️ &nbsp; once upon a midnight…</div><div className="floating-note note-two">🎨 &nbsp; add a little magic</div><div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" /><div className="art-sparkle sparkle-one">✳</div><div className="art-sparkle sparkle-two">✦</div><div className="art-sparkle sparkle-three">✧</div></div><div className="auth-art-footer">MADE FOR THE PLOT TWISTS.</div></div><div className="auth-form-side"><div className="auth-form-wrap"><p className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : 'YOUR STORY STARTS HERE'}</p><h2>{mode === 'login' ? 'Pick up where you left off.' : 'Let’s get you in the story.'}</h2><p className="muted">{mode === 'login' ? 'Your friends are waiting for your next chapter.' : 'Make an account and invite your favorite co-authors.'}</p>{(localError || initialError) && <div className="alert alert-error">{localError || initialError}<button onClick={() => { setLocalError(''); onError('') }} aria-label="Dismiss error"><X size={15} /></button></div>}{message && <div className="alert alert-success">{message}</div>}<form onSubmit={(event) => void submit(event)} className="form-stack">{mode === 'signup' && <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} minLength={3} maxLength={24} pattern="[a-zA-Z0-9_]+" placeholder="wordwizard" required autoComplete="username" /></label>}<label>Email address<input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="you@example.com" required autoComplete="email" /></label><label>Password<input value={password} onChange={(e) => setPassword(e.target.value)} type="password" minLength={8} placeholder="At least 8 characters" required autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label><button className="button button-primary auth-submit" disabled={busy}>{busy ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create my account'}<ArrowRight size={16} /></button></form><p className="auth-switch">{mode === 'login' ? 'New to Fortune?' : 'Already have a Fortune account?'} <button onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setLocalError(''); onError(''); setMessage('') }}>{mode === 'login' ? 'Create an account' : 'Sign in'}</button></p><p className="auth-footnote"><span><Check size={13} /></span> Saved privately in this browser. Not encrypted or synced.</p></div></div></div>
}

function Dashboard({ username, currentUserId, stories, store, now, onOpen, onCreate, onJoin, onlyStories }: {
  username: string; currentUserId: string; stories: LocalRoom[]; store: LocalStore; now: number
  onOpen: (id: string) => void; onCreate: () => void; onJoin: () => void; onlyStories: boolean
}) {
  const activeStories = stories.filter((room) => room.status === 'in_progress')
  const completedStories = stories.filter((room) => room.status === 'completed')
  const activity = stories.flatMap((room) => room.events.map((event) => ({ ...event, roomTitle: room.title })))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8)
  const storytellerCount = new Set(stories.flatMap((room) => room.members.filter((member) => member.isActive).map((member) => member.userId))).size
  return <div className="dashboard-page">
    {!onlyStories && <section className="welcome-banner"><div className="welcome-copy"><span className="eyebrow"><Sparkles size={13} /> YOUR STORYVERSE, YOUR RULES</span><h1>Hey, {username}<span className="wave"> ✨</span></h1><p>Ready to make something wonderfully unexpected?</p><div className="welcome-actions"><button className="button button-light" onClick={onCreate}><Plus size={16} /> Start a story</button><button className="button button-outline-light" onClick={onJoin}><DoorOpen size={16} /> Join with code</button></div></div><div className="welcome-illustration" aria-hidden="true"><div className="moon" /><span className="star star-a">✦</span><span className="star star-b">✧</span><span className="star star-c">✳</span><div className="book-art"><div className="book-page"><span>chapter<br />one</span><i>✳</i></div></div><div className="orbit-dot" /></div></section>}
    <div className="section-heading"><div><p className="eyebrow">{onlyStories ? 'ALL THE WORLDS YOU’RE IN' : 'BACK TO THE PLOT'}</p><h2>{onlyStories ? 'My stories' : 'Your stories'}</h2></div><div className="heading-actions"><span className="story-count">{activeStories.length} in progress</span></div></div>
    {!onlyStories && <div className="quick-stats"><div className="stat-card"><span className="stat-icon violet"><BookOpen size={17} /></span><div><strong>{activeStories.length}</strong><span>stories in progress</span></div></div><div className="stat-card"><span className="stat-icon blue"><Users size={17} /></span><div><strong>{storytellerCount}</strong><span>storytellers together</span></div></div><div className="stat-card"><span className="stat-icon orange"><Sparkles size={17} /></span><div><strong>{completedStories.length}</strong><span>finished stories</span></div></div></div>}
    {stories.length ? <div className="story-grid">{(onlyStories ? stories : activeStories).map((room, index) => <StoryCard key={room.id} room={room} store={store} now={now} currentUserId={currentUserId} index={index} onClick={() => onOpen(room.id)} />)}
      {completedStories.length > 0 && <div className="completed-row"><span>COMPLETED</span><div className="completed-list">{completedStories.map((room) => <button key={room.id} onClick={() => onOpen(room.id)}><Check size={15} />{room.title}<ArrowRight size={14} /></button>)}</div></div>}
    </div> : <EmptyStories onCreate={onCreate} onJoin={onJoin} />}
    {!onlyStories && <div className="lower-grid"><section className="activity-card"><div className="activity-heading"><div><p className="eyebrow">THE LATEST</p><h3>Story activity</h3></div><span className="live-pill"><i /> ON THIS DEVICE</span></div>{activity.length ? <div className="activity-list">{activity.slice(0, 5).map((event) => <ActivityItem key={event.id} event={event} store={store} now={now} />)}</div> : <p className="activity-empty">The first plot twist is yours to write.</p>}</section><aside className="prompt-card"><span className="prompt-icon"><WandSparkles size={17} /></span><p className="eyebrow">A LITTLE INSPIRATION</p><h3>“The map was never meant to lead here.”</h3><span className="prompt-caption">A first line, a drawing, or both. Your move.</span><button onClick={onCreate}>Start a story <ArrowRight size={15} /></button></aside></div>}
  </div>
}

function StoryCard({ room, store, now, currentUserId, index, onClick }: { room: LocalRoom; store: LocalStore; now: number; currentUserId: string; index: number; onClick: () => void }) {
  const turn = getActiveTurn(room)
  const next = room.members.find((member) => member.userId === turn?.userId)
  const nextUser = store.users.find((user) => user.id === next?.userId)
  const activeMembers = room.members.filter((member) => member.isActive)
  return <button className={`story-card story-tint-${index % 4}`} onClick={onClick}>
    <div className="story-card-top"><span className={`status-tag ${room.status === 'completed' ? 'status-complete' : ''}`}><i />{room.status === 'completed' ? 'Completed' : 'In progress'}</span><ArrowDownRight className="story-arrow" size={18} /></div>
    <div className="story-card-title"><span className={`story-emoji story-emoji-${index % 4}`}>{['✳', '☾', '✿', '✦'][index % 4]}</span><div><h3>{room.title}</h3><p>{room.description || 'A story without a map.'}</p></div></div>
    <div className="story-next-turn"><span className="next-turn-avatar"><Avatar user={nextUser} size="small" /></span><span className="next-turn-copy"><small>{next?.userId === currentUserId ? 'YOUR TURN' : 'UP NEXT'}</small><strong>{next?.userId === currentUserId ? 'It’s your turn' : nextUser?.username ?? 'Waiting for players'}</strong></span><span className="turn-time"><Clock3 size={13} />{turn ? formatRemaining(turn.deadlineAt, now) : '—'}</span></div>
    <div className="story-card-footer"><div className="avatar-stack">{activeMembers.slice(0, 4).map((member) => <Avatar key={member.userId} user={store.users.find((user) => user.id === member.userId)} size="small" />)}{activeMembers.length > 4 && <span className="avatar-overflow">+{activeMembers.length - 4}</span>}</div><span>{activeMembers.length} {activeMembers.length === 1 ? 'storyteller' : 'storytellers'}</span><span className="story-mode">{room.contributionMode === 'both' ? '✍︎ + ✎' : room.contributionMode === 'draw' ? '✎ Draw' : '✍ Write'}</span></div>
  </button>
}

function EmptyStories({ onCreate, onJoin }: { onCreate: () => void; onJoin: () => void }) {
  return <div className="empty-stories"><div className="empty-illustration"><div className="empty-page"><span>?</span><i>✦</i></div><span className="empty-spark">✳</span><span className="empty-spark two">✧</span></div><p className="eyebrow">A BLANK PAGE IS FULL OF POSSIBILITIES</p><h3>Your next favorite story starts here.</h3><p>Start a new adventure with friends or join one that’s already unfolding.</p><div><button className="button button-primary" onClick={onCreate}><Plus size={16} /> Create a story</button><button className="button button-quiet" onClick={onJoin}>Join with a code <ArrowRight size={15} /></button></div></div>
}

function ActivityItem({ event, store, now }: { event: LocalRoomEvent & { roomTitle: string }; store: LocalStore; now: number }) {
  const user = store.users.find((item) => item.id === event.userId)
  const verb: Record<string, string> = { contribution: 'added a new chapter to', drawing: 'added a drawing to', turn_skipped: 'missed a turn in', member_joined: 'joined', story_completed: 'finished', story_reopened: 'reopened' }
  const minutes = Math.round((new Date(event.createdAt).getTime() - now) / 60_000)
  return <div className="activity-item"><span className="activity-symbol">{event.eventType === 'drawing' ? '🎨' : event.eventType === 'turn_skipped' ? '⏭' : event.eventType === 'member_joined' ? '👋' : '✍️'}</span><div><p><strong>{user?.username ?? 'A storyteller'}</strong> {verb[event.eventType] ?? 'updated'} <strong>{event.roomTitle}</strong></p><span>{new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(minutes, 'minute')}</span></div></div>
}

function CreateStory({ userId, onCreated, onError, persist }: { userId: string; onCreated: (id: string) => void; onError: (message: string) => void; persist: (mutate: (store: LocalStore) => void) => boolean }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [hours, setHours] = useState('24')
  const [mode, setMode] = useState<ContributionMode>('both')
  const [busy, setBusy] = useState(false)
  const submit = (event: FormEvent) => {
    event.preventDefault(); setBusy(true); onError('')
    let roomId = ''
    const saved = persist((store) => { roomId = createStoryRoom(store, userId, { title, description, turnHours: Number(hours), mode }).id })
    setBusy(false)
    if (saved && roomId) onCreated(roomId)
  }
  const modes = [
    { value: 'write', name: 'Words only', description: 'Take turns writing a paragraph.' },
    { value: 'draw', name: 'Drawings only', description: 'Tell your story one sketch at a time.' },
    { value: 'both', name: 'A little of both', description: 'Let each turn switch between words and art.' },
  ] as const
  return <div className="form-page"><div className="form-page-header"><span className="eyebrow"><Sparkles size={13} /> THE BEGINNING OF SOMETHING</span><h1>Start a new story.</h1><p>Set the scene. Your friends will help write the rest.</p></div><form className="create-form" onSubmit={submit}><div className="form-section"><span className="form-section-number">01</span><div className="form-section-body"><h3>Set the scene</h3><label>Story title<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={64} placeholder="e.g. The Last Train to Elsewhere" required /></label><label>A little context <span className="optional">(optional)</span><textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={240} placeholder="A tiny hint about where this might go…" rows={3} /></label></div></div><div className="form-section"><span className="form-section-number">02</span><div className="form-section-body"><h3>Choose your playground</h3><div className="mode-options">{modes.map(({ value, name, description: sub }) => <button type="button" className={`mode-option ${mode === value ? 'mode-selected' : ''}`} key={value} onClick={() => setMode(value)}><span className="mode-option-icon">{value === 'write' ? <FileText size={18} /> : value === 'draw' ? <Palette size={18} /> : <Sparkles size={18} />}</span><span><strong>{name}</strong><small>{sub}</small></span><span className="radio-dot">{mode === value && <i />}</span></button>)}</div></div></div><div className="form-section"><span className="form-section-number">03</span><div className="form-section-body"><h3>Give turns room to breathe</h3><label>Time per turn<select value={hours} onChange={(e) => setHours(e.target.value)}>{[1, 6, 12, 24, 48, 72].map((n) => <option key={n} value={n}>{n === 24 ? '24 hours (a day)' : `${n} ${n === 1 ? 'hour' : 'hours'}`}</option>)}</select></label><p className="field-note"><Clock3 size={14} /> The deadline is saved on this device.</p></div></div><div className="create-form-footer"><button type="submit" className="button button-primary" disabled={busy || !title.trim()}>{busy ? 'Creating your room…' : 'Create my story'}<ArrowRight size={16} /></button><span>Invite friends using this browser’s shared story code.</span></div></form></div>
}

function JoinStory({ initialCode, userId, persist, onJoined, onError }: { initialCode: string; userId: string; persist: (mutate: (store: LocalStore) => void) => boolean; onJoined: (id: string) => void; onError: (message: string) => void }) {
  const [code, setCode] = useState(initialCode.toUpperCase())
  const [busy, setBusy] = useState(false)
  const submit = (event: FormEvent) => {
    event.preventDefault(); setBusy(true); onError('')
    let roomId = ''
    const saved = persist((store) => { roomId = joinStoryRoom(store, userId, code).id })
    setBusy(false)
    if (saved && roomId) onJoined(roomId)
  }
  return <div className="join-page"><div className="join-card"><div className="join-art"><span>✦</span><span>✧</span><span>✳</span><div className="join-book">📖</div><div className="join-confetti">✦ &nbsp; ✿ &nbsp; ✧</div></div><p className="eyebrow">SOMEONE SAVED YOU A SEAT</p><h1>Join the story.</h1><p>Enter the invite code your friend shared with you. To join, open Fortune in the same browser profile where their story is saved.</p><form onSubmit={submit}><label htmlFor="invite-code">INVITE CODE</label><input id="invite-code" className="invite-input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))} maxLength={8} placeholder="E.G. MOON7X" required /><button className="button button-primary" disabled={busy || code.length < 8}>{busy ? 'Finding your story…' : 'Join this story'}<ArrowRight size={16} /></button></form><span className="join-secure"><span>✦</span> Stories stay in this browser’s local storage.</span></div></div>
}

function ProfilePage({ user, onUpdated, onError, persist }: { user: LocalUser; onUpdated: () => void; onError: (message: string) => void; persist: (mutate: (store: LocalStore) => void) => boolean }) {
  const [username, setUsername] = useState(user.username)
  const [saved, setSaved] = useState(false)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const avatarRef = useRef<HTMLInputElement>(null)
  const save = (event: FormEvent) => {
    event.preventDefault()
    if (username.trim() === user.username) return
    const nextName = username.trim()
    const result = persist((store) => {
      if (store.users.some((item) => item.id !== user.id && item.username.toLowerCase() === nextName.toLowerCase())) throw new Error('That username is already taken.')
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(nextName)) throw new Error('Use 3–24 letters, numbers, or underscores for your username.')
      const current = store.users.find((item) => item.id === user.id)
      if (!current) throw new Error('Your local profile could not be found.')
      current.username = nextName
    })
    if (result) { onUpdated(); setSaved(true); window.setTimeout(() => setSaved(false), 2500) }
  }
  const uploadAvatar = async (file?: File) => {
    if (!file) return
    if (!file.type.startsWith('image/') || file.size > 1_000_000) { onError('Choose an image under 1 MB to fit local browser storage.'); return }
    setAvatarUploading(true); onError('')
    try {
      const avatarUrl = await fileToDataUrl(file)
      const result = persist((store) => {
        const current = store.users.find((item) => item.id === user.id)
        if (!current) throw new Error('Your local profile could not be found.')
        current.avatarUrl = avatarUrl
      })
      if (result) onUpdated()
    } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not load that profile picture.') }
    finally { setAvatarUploading(false) }
  }
  return <div className="profile-page"><div className="profile-header"><span className="eyebrow">YOUR LITTLE CORNER OF THE STORYVERSE</span><h1>Your profile.</h1><p>Put a face (or a favorite character) to your name.</p></div><section className="profile-card"><div className="profile-avatar-area"><div className="profile-avatar-large"><Avatar user={user} size="large" /><button className="avatar-edit" onClick={() => avatarRef.current?.click()} title="Upload profile picture"><Upload size={15} /></button></div><div><strong>Your story portrait</strong><span>JPG, PNG or WebP. 1 MB max; stored in this browser.</span><button className="text-button" onClick={() => avatarRef.current?.click()} disabled={avatarUploading}>{avatarUploading ? 'Loading…' : 'Upload a photo'}</button><input ref={avatarRef} type="file" accept="image/*" hidden onChange={(e) => { void uploadAvatar(e.target.files?.[0]); e.target.value = '' }} /></div></div><form className="profile-form" onSubmit={save}><label>YOUR USERNAME<div className="input-prefix"><span>@</span><input value={username} onChange={(e) => setUsername(e.target.value)} minLength={3} maxLength={24} pattern="[a-zA-Z0-9_]+" required /></div><small>Letters, numbers, and underscores. Everyone using this browser can see it.</small></label><label>EMAIL ADDRESS<input value={user.email} readOnly /></label><div className="profile-form-footer"><span>{saved && <><Check size={15} /> Saved on this device.</>}</span><button className="button button-primary" disabled={username.trim() === user.username}>Save changes<Check size={15} /></button></div></form></section></div>
}

function SettingsPage({ userId, stories, store, onError, onSignOut }: { userId: string; stories: LocalRoom[]; store: LocalStore; onError: (message: string) => void; onSignOut: () => void }) {
  const [done, setDone] = useState(false)
  const exportStories = () => {
    try {
      const archive = {
        exportedAt: new Date().toISOString(),
        rooms: stories.map((room) => ({
          title: room.title,
          description: room.description,
          status: room.status,
          contributions: room.contributions.map((item) => ({
            ...item, username: store.users.find((user) => user.id === item.userId)?.username ?? 'Unknown',
          })),
          skippedTurns: room.events.filter((event) => event.eventType === 'turn_skipped'),
        })),
      }
      const blob = new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'my-fortune-stories.json'; anchor.click(); URL.revokeObjectURL(url)
      setDone(true); window.setTimeout(() => setDone(false), 2500)
    } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not export this browser’s stories.') }
  }
  const exportAllData = () => {
    try {
      const blob = new Blob([JSON.stringify({ version: store.version, exportedAt: new Date().toISOString(), userId, rooms: stories, drafts: store.drafts }, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'fortune-local-backup.json'; anchor.click(); URL.revokeObjectURL(url)
    } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not export the local backup.') }
  }
  return <div className="settings-page"><div className="profile-header"><span className="eyebrow">A FEW HOUSEKEEPING BITS</span><h1>Settings.</h1><p>Fortune data lives in this browser only. Use the same browser profile to continue your stories.</p></div><section className="setting-card"><div className="setting-icon"><FileText size={19} /></div><div><h3>Your story archive</h3><p>Download a readable copy of all contributions from your stories.</p></div><button className="button button-secondary" onClick={exportStories}>{done ? 'Downloaded' : 'Export stories'}<ArrowRight size={15} /></button></section><section className="setting-card backup-card"><div className="setting-icon"><Upload size={19} /></div><div><h3>Full local backup</h3><p>Save profiles, rooms, drawings and unfinished drafts to a JSON file.</p></div><button className="button button-secondary" onClick={exportAllData}>Back up data<ArrowRight size={15} /></button></section><div className="settings-note"><Clock3 size={16} /><p><strong>Local-only turn timers.</strong> Deadlines persist as timestamps and are checked while Fortune is open or when you reopen it. A browser cannot run a reliable background timer while closed.</p></div><button className="button button-quiet signout-button" onClick={onSignOut}><LogOut size={16} /> Sign out</button></div>
}

function StoryRoom({ roomId, store, currentUser, now, persist, onBack, onError }: {
  roomId: string; store: LocalStore; currentUser: LocalUser; now: number
  persist: (mutate: (store: LocalStore) => void) => boolean; onBack: () => void; onError: (message: string) => void
}) {
  const room = store.rooms.find((item) => item.id === roomId)
  const turn = room ? getActiveTurn(room) : undefined
  const members = room?.members.filter((member) => member.isActive).sort((a, b) => a.turnPosition - b.turnPosition) ?? []
  const currentUserTurn = Boolean(room && room.status === 'in_progress' && turn?.userId === currentUser.id && new Date(turn.deadlineAt).getTime() > now)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showMembers, setShowMembers] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  if (!room) return <div className="empty-state"><p>This story room isn’t available in this browser.</p><button className="button button-secondary" onClick={onBack}>Back to stories</button></div>
  const copyInvite = async (link: boolean) => {
    try {
      await navigator.clipboard.writeText(link ? `${window.location.origin}/?join=${room.inviteCode}` : room.inviteCode)
      setCopied(true); window.setTimeout(() => setCopied(false), 2200)
    } catch { onError('Clipboard access was denied. Copy the room code manually: ' + room.inviteCode) }
  }
  const changeStatus = () => {
    if (!window.confirm(room.status === 'completed' ? 'Reopen this story?' : 'Mark this story as completed?')) return
    persist((data) => {
      const target = data.rooms.find((item) => item.id === roomId)
      if (!target || !target.members.some((member) => member.userId === currentUser.id && member.isActive && member.role === 'owner')) throw new Error('Only the story creator can change its status.')
      target.status = target.status === 'completed' ? 'in_progress' : 'completed'
      target.updatedAt = new Date().toISOString()
      target.events.push({ id: makeId(), eventType: target.status === 'completed' ? 'story_completed' : 'story_reopened', userId: currentUser.id, turnNumber: null, createdAt: target.updatedAt })
    })
  }
  const leaveRoom = () => {
    if (!window.confirm('Leave this story? Your current turn will be skipped, but simply closing this page never skips a turn.')) return
    persist((data) => {
      const target = data.rooms.find((item) => item.id === roomId)
      if (!target) throw new Error('Story room not found.')
      const member = target.members.find((item) => item.userId === currentUser.id && item.isActive)
      if (!member) throw new Error('You are no longer in this story.')
      member.isActive = false
      if (member.role === 'owner') {
        const nextOwner = target.members.filter((item) => item.isActive).sort((a, b) => a.turnPosition - b.turnPosition)[0]
        if (nextOwner) { member.role = 'member'; nextOwner.role = 'owner' }
      }
      const activeTurn = getActiveTurn(target)
      if (activeTurn?.userId === currentUser.id) skipTurn(data, target, activeTurn)
    })
    onBack()
  }
  const isOwner = members.some((member) => member.userId === currentUser.id && member.role === 'owner')
  const contributions = [...room.contributions].sort((a, b) => a.turnNumber - b.turnNumber)
  const timeline = [
    ...contributions.map((item) => ({ type: 'contribution' as const, turnNumber: item.turnNumber, contribution: item })),
    ...room.events.filter((item) => item.eventType === 'turn_skipped').map((item) => ({ type: 'skip' as const, turnNumber: item.turnNumber ?? 0, event: item })),
  ].sort((a, b) => a.turnNumber - b.turnNumber)
  const remaining = turn ? formatRemaining(turn.deadlineAt, now) : '—'
  const eventsRecent = [...room.events].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  return <div className="room-page">
    <div className="room-heading"><button className="back-link" onClick={onBack}><ArrowLeft size={15} /> All stories</button><div className="room-heading-main"><div><div className="room-overline"><span className={`status-tag ${room.status === 'completed' ? 'status-complete' : ''}`}><i />{room.status === 'completed' ? 'Completed' : 'In progress'}</span><span className="room-code"><span>ROOM</span> {room.inviteCode}</span></div><h1>{room.title}</h1>{room.description && <p>{room.description}</p>}</div><div className="room-actions"><button className="button button-secondary" onClick={() => setInviteOpen(true)}><Users size={16} /> Invite friends</button>{isOwner && <><button className="icon-button" title="Room settings" onClick={() => setSettingsOpen(true)}><Settings2 size={17} /></button><button className="icon-button" title={room.status === 'completed' ? 'Reopen story' : 'Complete story'} onClick={changeStatus}><Check size={17} /></button></>}<button className="icon-button" title="Leave story" onClick={leaveRoom}><DoorOpen size={17} /></button></div></div></div>
    <section className={`turn-banner ${currentUserTurn ? 'my-turn-banner' : ''}`}><div className="turn-banner-icon">{currentUserTurn ? <Sparkles size={20} /> : <Clock3 size={20} />}</div><div className="turn-banner-copy"><span className="eyebrow">{currentUserTurn ? 'YOUR MOMENT IS NOW' : 'THE STORY IS IN GOOD HANDS'}</span><h2>{currentUserTurn ? 'You’re up next.' : <>{store.users.find((user) => user.id === turn?.userId)?.username ?? 'Waiting for a storyteller'} <span>has the next turn</span></>}</h2><p>{currentUserTurn ? `Your ${turn?.mode === 'draw' ? 'drawing' : 'writing'} turn is waiting. Take your time.` : 'The turn stays here until a contribution is submitted or its deadline passes.'}</p></div><div className="turn-banner-timer"><span><Clock3 size={14} /> TIME LEFT</span><strong>{remaining}</strong><small>Turns last {room.turnHours} hours</small></div></section>
    <div className="room-layout"><section className="timeline-column"><div className="timeline-heading"><div><p className="eyebrow">THE STORY SO FAR</p><h2>One turn at a time.</h2></div><span>{contributions.length} {contributions.length === 1 ? 'chapter' : 'chapters'}</span></div>
      <div className="timeline">
        {!timeline.length && <div className="timeline-empty"><span>✧</span><h3>The first page is still blank.</h3><p>When the storyteller takes their turn, their contribution will appear here.</p></div>}
        {timeline.map((entry) => entry.type === 'skip'
          ? <article className="skipped-event" key={entry.event.id}><span className="skip-icon"><Timer size={15} /></span><span><strong>{store.users.find((user) => user.id === entry.event.userId)?.username ?? 'A storyteller'}’s turn was skipped</strong><small>Their time ran out, so the story kept moving.</small></span><time>{new Date(entry.event.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time></article>
          : <ContributionCard key={entry.contribution.id} contribution={entry.contribution} index={entry.turnNumber} user={store.users.find((item) => item.id === entry.contribution.userId)} />)}
      </div>
      {currentUserTurn && room.status === 'in_progress' && turn && <ContributionEditor key={turn.id} room={room} turn={turn} userId={currentUser.id} draft={store.drafts[draftKey(room.id, currentUser.id)]} persist={persist} onError={onError} />}
      {turn && !currentUserTurn && turn.userId === currentUser.id && room.status === 'in_progress' && <div className="waiting-editor"><span className="waiting-dots"><i /><i /><i /></span><div><strong>Your deadline has passed.</strong><p>This browser is recording the skip and moving to the next storyteller.</p></div></div>}
      {turn && !currentUserTurn && turn.userId !== currentUser.id && room.status === 'in_progress' && <div className="waiting-editor"><span className="waiting-dots"><i /><i /><i /></span><div><strong>The next words are on their way.</strong><p>When {store.users.find((user) => user.id === turn.userId)?.username ?? 'your friend'} takes their turn, it’ll appear right here.</p></div><div className="waiting-avatars">{members.slice(0, 4).map((member) => <Avatar key={member.userId} user={store.users.find((user) => user.id === member.userId)} size="small" />)}</div></div>}
      {room.status === 'completed' && <div className="completed-banner"><span>✦</span><div><strong>And that’s a wrap.</strong><p>This story is complete. An owner can reopen it from the room menu.</p></div></div>}
    </section>
    <aside className="room-sidebar"><section className="players-card"><div className="players-card-heading"><div><p className="eyebrow">THE CAST</p><h3>Storytellers <span>{members.length}</span></h3></div><button className="icon-button" onClick={() => setShowMembers((value) => !value)} aria-label="Toggle storyteller management"><ChevronDown size={17} /></button></div><div className="turn-order">{members.map((member, index) => <div key={member.userId} className={`member-row ${member.userId === turn?.userId ? 'member-current' : ''}`}><span className="member-order">{String(index + 1).padStart(2, '0')}</span><Avatar user={store.users.find((user) => user.id === member.userId)} size="small" /><div className="member-copy"><strong>{store.users.find((user) => user.id === member.userId)?.username ?? 'Storyteller'}{member.userId === currentUser.id ? <small>YOU</small> : null}</strong><span>{member.role === 'owner' ? 'Story creator' : 'Storyteller'}</span></div>{member.role === 'owner' && <Crown size={14} className="member-crown" />}{member.userId === turn?.userId && <span className="member-turn-pill">UP</span>}</div>)}</div>    {showMembers && <MemberManagement room={room} members={members} currentUser={currentUser} store={store} persist={persist} />}</section><section className="room-info-card"><p className="eyebrow">THE HOUSE RULES</p><div className="room-info-line"><span><Clock3 size={14} /> Turn length</span><strong>{room.turnHours} hours</strong></div><div className="room-info-line"><span><Palette size={14} /> Story style</span><strong>{room.contributionMode === 'both' ? 'Words + art' : room.contributionMode === 'draw' ? 'Drawings' : 'Writing'}</strong></div><div className="room-info-line"><span><Users size={14} /> Turn order</span><strong>Fixed & fair</strong></div></section><section className="invite-mini-card"><span className="invite-mini-icon"><MessageCircle size={16} /></span><h3>More friends, more plot twists.</h3><p>Invite a friend to add their voice to this story.</p><button onClick={() => setInviteOpen(true)}>Copy invite link <ArrowRight size={14} /></button></section></aside></div>
    <div className="room-activity"><span className="eyebrow">ROOM ACTIVITY</span><div>{eventsRecent.slice(0, 5).map((event) => <span key={event.id}><i />{event.eventType.replaceAll('_', ' ')} <small>{new Date(event.createdAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</small></span>)}</div></div>
    {inviteOpen && <div className="modal-backdrop" onClick={() => setInviteOpen(false)}><div className="invite-modal" onClick={(event) => event.stopPropagation()}><button className="modal-close" onClick={() => setInviteOpen(false)} aria-label="Close"><X size={18} /></button><span className="invite-modal-icon"><Users size={20} /></span><p className="eyebrow">GATHER YOUR STORYTELLERS</p><h2>Every good story gets better with friends.</h2><p>Share the code with someone who uses this same browser profile.</p><div className="invite-code-box"><div><small>YOUR STORY CODE</small><strong>{room.inviteCode}</strong></div><button className="button button-secondary" onClick={() => void copyInvite(false)}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copied' : 'Copy code'}</button></div><button className="button button-primary invite-link-button" onClick={() => void copyInvite(true)}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Invite link copied!' : 'Copy invite link'}</button><span className="invite-footnote">Local stories aren’t shared across devices.</span></div></div>}
    {settingsOpen && <RoomSettingsModal room={room} currentUser={currentUser} persist={persist} onClose={() => setSettingsOpen(false)} onError={onError} />}
  </div>
}

function ContributionCard({ contribution, index, user }: { contribution: LocalContribution; index: number; user?: LocalUser }) {
  return <article className={`contribution contribution-${contribution.kind}`}><div className="contribution-rail"><Avatar user={user} size="normal" /><span className="rail-line" /></div><div className="contribution-card"><div className="contribution-meta"><div><strong>{user?.username ?? 'Storyteller'}</strong><span className="contribution-kind">{contribution.kind === 'draw' ? <><Palette size={12} /> Illustration</> : <><FileText size={12} /> Chapter</>}</span></div><span>#{String(index).padStart(2, '0')} <i>·</i> {new Date(contribution.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></div>{contribution.kind === 'draw' ? contribution.imageData ? <img className="contribution-drawing" src={contribution.imageData} alt={`Drawing by ${user?.username ?? 'a storyteller'}`} /> : <div className="drawing-placeholder">Drawing unavailable</div> : <p className="contribution-body">{contribution.body}</p>}</div></article>
}

function ContributionEditor({ room, turn, userId, draft, persist, onError }: {
  room: LocalRoom; turn: LocalTurn; userId: string; draft?: LocalDraft
  persist: (mutate: (store: LocalStore) => void) => boolean; onError: (message: string) => void
}) {
  const [body, setBody] = useState(draft?.kind === 'write' ? draft.content : '')
  const [imageData, setImageData] = useState(draft?.kind === 'draw' ? draft.content : '')
  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current) }, [])

  const saveDraft = (kind: TurnMode, content: string) => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setSaving(true)
      const saved = persist((store) => {
        const target = store.rooms.find((item) => item.id === room.id)
        if (!target) throw new Error('Story room not found.')
        saveStoryDraft(store, target, userId, kind, content)
      })
      setSaving(false)
      if (saved) timer.current = null
    }, kind === 'draw' ? 100 : 450)
  }
  const submit = (event?: FormEvent, drawingData?: string) => {
    event?.preventDefault()
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null }
    setSubmitting(true); onError('')
    let turnExpired = false
    const saved = persist((store) => {
      const target = store.rooms.find((item) => item.id === room.id)
      if (!target) throw new Error('Story room not found.')
      const submitted = submitContribution(store, target, userId, turn.mode, body, turn.mode === 'draw' ? drawingData ?? imageData : null)
      turnExpired = !submitted
    })
    setSubmitting(false)
    if (saved && turnExpired) onError('Your turn deadline passed. The skip was saved and the story moved on.')
  }
  return <section className="contribution-editor"><div className="editor-topline"><span className="editor-turn-badge">{turn.mode === 'draw' ? <Palette size={13} /> : <FileText size={13} />}{turn.mode === 'draw' ? 'YOUR DRAWING TURN' : 'YOUR WRITING TURN'}</span><span className="draft-status">{saving ? <><span className="saving-dot" /> Saving draft…</> : <><Check size={13} /> Draft saves on this device</>}</span></div>
    {turn.mode === 'write'
      ? <><label className="visually-hidden" htmlFor="story-draft">Your story paragraph</label><textarea id="story-draft" className="story-textarea" value={body} onChange={(event) => { setBody(event.target.value); saveDraft('write', event.target.value) }} onBlur={() => { if (timer.current) { window.clearTimeout(timer.current); timer.current = null; const saved = persist((store) => { const target = store.rooms.find((item) => item.id === room.id); if (!target) throw new Error('Story room not found.'); saveStoryDraft(store, target, userId, 'write', body) }); if (!saved) onError('Your draft could not be saved in this browser.') } }} placeholder="The next part of the story is yours to tell…" maxLength={4000} /><div className="editor-footer"><span>{body.length}/4000 characters · Your draft stays private until submitted.</span><button className="button button-primary" onClick={() => submit()} disabled={submitting || !body.trim()}>{submitting ? 'Adding your chapter…' : 'Add to the story'}<Send size={15} /></button></div></>
      : <DrawingEditor imageData={imageData} setImageData={setImageData} onDraft={(image) => {
        return persist((store) => {
          const target = store.rooms.find((item) => item.id === room.id)
          if (!target) throw new Error('Story room not found.')
          saveStoryDraft(store, target, userId, 'draw', image)
        })
      }} onSubmit={(image) => submit(undefined, image)} onError={onError} busy={submitting} />}
  </section>
}

function DrawingEditor({ imageData, setImageData, onDraft, onSubmit, onError, busy }: { imageData: string; setImageData: (data: string) => void; onDraft: (data: string) => boolean; onSubmit: (data: string) => void; onError: (message: string) => void; busy: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const lastPoint = useRef<{ x: number; y: number } | null>(null)
  const undoStack = useRef<ImageData[]>([])
  const redoStack = useRef<ImageData[]>([])
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [color, setColor] = useState('#b8a2ff')
  const [brush, setBrush] = useState(5)
  const [eraser, setEraser] = useState(false)
  const [busySave, setBusySave] = useState(false)
  const [modified, setModified] = useState(false)
  const canvasReady = useRef(false)

  useEffect(() => {
    if (canvasReady.current) return
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    if (imageData) {
      canvasReady.current = false
      const image = new Image()
      image.onload = () => { context.drawImage(image, 0, 0, canvas.width, canvas.height); canvasReady.current = true }
      image.onerror = () => { canvasReady.current = true }
      image.src = imageData
    } else canvasReady.current = true
  }, [imageData])

  const snapshot = () => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    undoStack.current = [...undoStack.current.slice(-19), context.getImageData(0, 0, canvas.width, canvas.height)]
    redoStack.current = []
    setUndoCount(undoStack.current.length); setRedoCount(0)
  }
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - rect.left) * event.currentTarget.width / rect.width, y: (event.clientY - rect.top) * event.currentTarget.height / rect.height }
  }
  const pointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!canvasReady.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    snapshot(); drawing.current = true; lastPoint.current = point(event); setModified(true)
  }
  const persistCanvas = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const image = canvas.toDataURL('image/png')
    if (image.length > DRAWING_LIMIT) { setBusySave(false); onError('This drawing is too large for browser storage. Try a simpler drawing.'); return }
    if (onDraft(image)) { setImageData(image); setModified(false) }
    setBusySave(false)
  }
  const pointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !lastPoint.current) return
    const context = canvasRef.current?.getContext('2d')
    if (!context) return
    const current = point(event)
    context.beginPath(); context.moveTo(lastPoint.current.x, lastPoint.current.y); context.lineTo(current.x, current.y)
    context.lineWidth = brush; context.lineCap = 'round'; context.lineJoin = 'round'
    context.globalCompositeOperation = eraser ? 'destination-out' : 'source-over'
    context.strokeStyle = color; context.stroke(); context.globalCompositeOperation = 'source-over'
    lastPoint.current = current
  }
  const pointerUp = () => {
    const completedStroke = drawing.current
    drawing.current = false; lastPoint.current = null
    if (completedStroke) { setBusySave(true); window.setTimeout(persistCanvas, 0) }
  }
  const undo = () => {
    const canvas = canvasRef.current; const context = canvas?.getContext('2d')
    const image = undoStack.current.pop()
    if (canvas && context && image) {
      redoStack.current.push(context.getImageData(0, 0, canvas.width, canvas.height)); context.putImageData(image, 0, 0)
      setUndoCount(undoStack.current.length); setRedoCount(redoStack.current.length); setModified(true); setBusySave(true); window.setTimeout(persistCanvas, 0)
    }
  }
  const redo = () => {
    const canvas = canvasRef.current; const context = canvas?.getContext('2d')
    const image = redoStack.current.pop()
    if (canvas && context && image) {
      undoStack.current.push(context.getImageData(0, 0, canvas.width, canvas.height)); context.putImageData(image, 0, 0)
      setUndoCount(undoStack.current.length); setRedoCount(redoStack.current.length); setModified(true); setBusySave(true); window.setTimeout(persistCanvas, 0)
    }
  }
  const clear = () => {
    const canvas = canvasRef.current; const context = canvas?.getContext('2d')
    if (canvas && context) { snapshot(); context.clearRect(0, 0, canvas.width, canvas.height); setModified(true); setBusySave(true); window.setTimeout(persistCanvas, 0) }
  }
  const submitDrawing = () => {
    if (!imageData && !modified) return
    if (!canvasReady.current) { onError('Your saved drawing is still loading. Please try again in a moment.'); return }
    const canvas = canvasRef.current
    if (!canvas) return
    setBusySave(true)
    const image = canvas.toDataURL('image/png')
    if (image.length > DRAWING_LIMIT) { setBusySave(false); onError('This drawing is too large for browser storage. Try a simpler drawing.'); return }
    if (!onDraft(image)) { setBusySave(false); return }
    setImageData(image); setBusySave(false); setModified(false); onSubmit(image)
  }
  return <div className="drawing-editor"><div className="drawing-toolbar"><div className="tool-group"><button className={`draw-tool ${!eraser ? 'tool-selected' : ''}`} onClick={() => setEraser(false)} title="Brush"><span>✎</span></button><button className={`draw-tool ${eraser ? 'tool-selected' : ''}`} onClick={() => setEraser(true)} title="Eraser"><span>◩</span></button><button className="draw-tool" onClick={undo} disabled={undoCount === 0} title="Undo"><ArrowLeft size={15} /></button><button className="draw-tool" onClick={redo} disabled={redoCount === 0} title="Redo"><ArrowRight size={15} /></button><button className="draw-tool" onClick={() => setBrush(Math.min(24, brush + 3))} title="Increase brush size"><Plus size={15} /></button></div><div className="color-swatches">{['#b8a2ff', '#7aa9ff', '#ff9b80', '#ffc76b', '#70d4b0', '#f4f1ff'].map((value) => <button key={value} className={`color-swatch ${color === value ? 'swatch-selected' : ''}`} style={{ backgroundColor: value }} onClick={() => { setColor(value); setEraser(false) }} aria-label={`Brush color ${value}`} />)}<label className="custom-color" title="Choose any color"><input type="color" value={color} onChange={(e) => { setColor(e.target.value); setEraser(false) }} /></label></div><label className="brush-size"><span>SIZE</span><input type="range" min="2" max="25" value={brush} onChange={(e) => setBrush(Number(e.target.value))} /></label><button className="draw-tool clear-tool" onClick={clear} title="Clear drawing"><Trash2 size={15} /></button></div><canvas ref={canvasRef} className="drawing-canvas" width={900} height={390} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} aria-label="Draw your story contribution" /><div className="editor-footer drawing-footer"><span>{busySave ? 'Saving your drawing…' : modified ? 'Saving your drawing…' : imageData ? 'Drawing draft saved on this device.' : 'Your unfinished drawing is saved privately.'}</span><button className="button button-primary" onClick={submitDrawing} disabled={busy || busySave || (!imageData && !modified)}>{busy ? 'Adding your drawing…' : 'Add your drawing'}<Send size={15} /></button></div></div>
}

function MemberManagement({ room, members, currentUser, store, persist }: { room: LocalRoom; members: LocalMember[]; currentUser: LocalUser; store: LocalStore; persist: (mutate: (store: LocalStore) => void) => boolean }) {
  const [busyId, setBusyId] = useState('')
  const isOwner = members.some((member) => member.userId === currentUser.id && member.role === 'owner')
  const remove = (userId: string) => {
    const user = room.members.find((member) => member.userId === userId)
    if (!user || !window.confirm(`Remove ${profileUserName(store, userId)} from this room?`)) return
    setBusyId(userId)
    persist((store) => {
      const target = store.rooms.find((item) => item.id === room.id)
      if (!target || !target.members.some((member) => member.userId === currentUser.id && member.isActive && member.role === 'owner')) throw new Error('Only the story creator can manage storytellers.')
      const removed = target.members.find((member) => member.userId === userId && member.isActive)
      if (!removed) throw new Error('That storyteller is no longer in this room.')
      removed.isActive = false
      const active = getActiveTurn(target)
      if (active?.userId === userId) skipTurn(store, target, active)
    })
    setBusyId('')
  }
  if (!isOwner) return <div className="member-manage"><span>Only the story creator can manage members. Turn order stays fixed.</span></div>
  return <div className="member-manage">{members.filter((member) => member.userId !== currentUser.id).map((member) => <button key={member.userId} onClick={() => remove(member.userId)} disabled={busyId === member.userId}><Trash2 size={13} />{busyId === member.userId ? 'Removing…' : `Remove ${profileUserName(store, member.userId)}`}</button>)}<span>Members keep their place in the turn order if they leave.</span></div>
}

function profileUserName(store: LocalStore, userId: string): string {
  return store.users.find((user) => user.id === userId)?.username ?? 'this storyteller'
}

function RoomSettingsModal({ room, currentUser, persist, onClose, onError }: { room: LocalRoom; currentUser: LocalUser; persist: (mutate: (store: LocalStore) => void) => boolean; onClose: () => void; onError: (message: string) => void }) {
  const [title, setTitle] = useState(room.title)
  const [description, setDescription] = useState(room.description ?? '')
  const [hours, setHours] = useState(String(room.turnHours))
  const [mode, setMode] = useState(room.contributionMode)
  const save = (event: FormEvent) => {
    event.preventDefault()
    const saved = persist((store) => {
      const target = store.rooms.find((item) => item.id === room.id)
      if (!target || !target.members.some((member) => member.userId === currentUser.id && member.isActive && member.role === 'owner')) throw new Error('Only the story creator can edit room settings.')
      if (title.trim().length < 1 || title.trim().length > 64) throw new Error('Story titles must be 1–64 characters.')
      if (description.trim().length > 240) throw new Error('Descriptions can be up to 240 characters.')
      target.title = title.trim(); target.description = description.trim() || null
      target.turnHours = Number(hours); target.contributionMode = mode
      target.updatedAt = new Date().toISOString()
    })
    if (saved) onClose()
    else onError('Could not save room settings.')
  }
  return <div className="modal-backdrop" onClick={onClose}><form className="room-settings-modal" onSubmit={save} onClick={(event) => event.stopPropagation()}><button type="button" className="modal-close" onClick={onClose} aria-label="Close"><X size={18} /></button><p className="eyebrow">THE STORY BEHIND THE STORY</p><h2>Room settings</h2><p className="settings-modal-copy">Only the story creator can change these settings. New turn lengths and styles apply from the next turn.</p><label>STORY TITLE<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={64} required /></label><label>DESCRIPTION<textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={240} rows={3} /></label><div className="settings-two-fields"><label>HOURS PER TURN<select value={hours} onChange={(event) => setHours(event.target.value)}>{[1, 6, 12, 24, 48, 72].map((value) => <option key={value} value={value}>{value} hours</option>)}</select></label><label>STORY STYLE<select value={mode} onChange={(event) => setMode(event.target.value as ContributionMode)}><option value="both">Writing + drawing</option><option value="write">Writing only</option><option value="draw">Drawing only</option></select></label></div><button className="button button-primary settings-save">Save room settings<Check size={15} /></button></form></div>
}

async function fileToDataUrl(file: File): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read that image.'))
    reader.onerror = () => reject(new Error('Could not read that image.'))
    reader.readAsDataURL(file)
  })
}

function NotificationPopover({ items, onClose }: { items: LocalNotification[]; onClose: () => void }) {
  return <div className="notification-popover"><div className="notification-popover-head"><strong>Notifications</strong><button onClick={onClose} aria-label="Close notifications"><X size={15} /></button></div>{items.length ? items.slice(-8).reverse().map((item) => <div className={`notification-row ${item.read ? '' : 'notification-unread'}`} key={item.id}><span className="notification-row-icon"><Bell size={14} /></span><span><strong>{item.message}</strong><small>{new Date(item.createdAt).toLocaleString()}</small></span></div>) : <p className="notification-empty">Nothing new yet. Your story will let you know when something happens.</p>}</div>
}

function pageLabel(page: Page) { return ({ home: 'Home', stories: 'My stories', create: 'Create a story', join: 'Join a story', profile: 'Profile', settings: 'Settings' })[page] }
