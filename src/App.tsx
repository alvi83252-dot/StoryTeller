import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react'
import {
  ArrowDownRight, ArrowLeft, ArrowRight, Bell, BookOpen, Check, ChevronDown, Clock3,
  Copy, Crown, DoorOpen, FileText, LogOut, Menu, MessageCircle, MoreHorizontal,
  Palette, Plus, Send, Settings2, Sparkles, Timer, Trash2, Upload, Users, WandSparkles,
  X, Zap,
} from 'lucide-react'
import { supabase } from './lib/supabase'
import type { Session } from '@supabase/supabase-js'
import './App.css'

type Profile = { id: string; username: string; avatar_url: string | null }
type Room = {
  id: string; title: string; description: string | null; invite_code: string; turn_hours: number
  contribution_mode: 'write' | 'draw' | 'both'; status: 'in_progress' | 'completed'; created_at: string
}
type Member = { user_id: string; turn_position: number; role: string; is_active: boolean; profile: Profile }
type Turn = {
  id: string; turn_number: number; user_id: string; mode: 'write' | 'draw'; started_at: string
  deadline_at: string; status: string
}
type Contribution = {
  id: string; turn_number: number; user_id: string; kind: 'write' | 'draw'; body: string | null
  image_path: string | null; created_at: string; profile: Profile; signedUrl?: string
}
type RoomEvent = { id: string; event_type: string; created_at: string; user_id: string | null; turn_number?: number | null; profile?: Profile }
type StorySummary = { room: Room; turn: Turn | null; members: Member[] }
type Page = 'home' | 'stories' | 'create' | 'join' | 'profile' | 'settings'

const isConfigured = Boolean(supabase)
const initialNow = Date.now()
const formatRemaining = (deadline: string, now: number) => {
  const ms = Math.max(0, new Date(deadline).getTime() - now)
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.floor((ms % 3_600_000) / 60_000)
  const seconds = Math.floor((ms % 60_000) / 1000)
  return hours ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

function Avatar({ profile, size = 'normal' }: { profile?: Profile | null; size?: 'small' | 'normal' | 'large' }) {
  return profile?.avatar_url
    ? <img className={`avatar avatar-${size}`} src={profile.avatar_url} alt={`${profile.username}'s avatar`} />
    : <span className={`avatar avatar-${size} avatar-fallback`}>{profile?.username?.slice(0, 1).toUpperCase() ?? '?'}</span>
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [authReady, setAuthReady] = useState(!isConfigured)
  const [page, setPage] = useState<Page>(new URLSearchParams(window.location.search).has('join') ? 'join' : 'home')
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null)
  const [stories, setStories] = useState<StorySummary[]>([])
  const [activity, setActivity] = useState<(RoomEvent & { room_title?: string })[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [mobileNav, setMobileNav] = useState(false)

  const loadDashboard = useCallback(async (userId: string) => {
    if (!supabase) return
    const membership = await supabase.from('room_members').select('room_id').eq('user_id', userId).eq('is_active', true)
    if (membership.error) { setError(membership.error.message); return }
    const ids = (membership.data ?? []).map((item) => item.room_id)
    if (!ids.length) { setStories([]); setActivity([]); return }
    const [roomsResult, turnsResult, membersResult] = await Promise.all([
      supabase.from('rooms').select('*').in('id', ids).order('updated_at', { ascending: false }),
      supabase.from('turns').select('*').in('room_id', ids).eq('status', 'active'),
      supabase.from('room_members').select('room_id,user_id,turn_position,role,is_active,profiles(id,username,avatar_url)').in('room_id', ids).eq('is_active', true).order('turn_position'),
    ])
    const failed = [roomsResult, turnsResult, membersResult].find((result) => result.error)
    if (failed?.error) { setError(failed.error.message); return }
    const currentTurns = new Map((turnsResult.data ?? []).map((turn) => [turn.room_id, turn as Turn]))
    const byRoom = new Map<string, Member[]>()
    for (const raw of membersResult.data ?? []) {
      const item = raw as unknown as { room_id: string; user_id: string; turn_position: number; role: string; is_active: boolean; profiles: Profile }
      byRoom.set(item.room_id, [...(byRoom.get(item.room_id) ?? []), { ...item, profile: item.profiles }])
    }
    setStories((roomsResult.data ?? []).map((room) => ({ room: room as Room, turn: currentTurns.get(room.id) ?? null, members: byRoom.get(room.id) ?? [] })))
    const eventRows = await supabase.from('room_events').select('id,event_type,created_at,user_id,rooms(title),profiles(id,username,avatar_url)').in('room_id', ids).order('created_at', { ascending: false }).limit(8)
    if (eventRows.error) { setError(eventRows.error.message); return }
    setActivity((eventRows.data ?? []).map((raw) => {
      const item = raw as unknown as RoomEvent & { rooms: { title: string }; profiles: Profile }
      return { ...item, profile: item.profiles, room_title: item.rooms?.title }
    }))
  }, [])

  useEffect(() => {
    const client = supabase
    if (!client) return
    let active = true
    client.auth.getSession().then(({ data, error: authError }) => {
      if (!active) return
      if (authError) setError(authError.message)
      setSession(data.session)
      setAuthReady(true)
    })
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      if (!nextSession) { setProfile(null); setStories([]); setActiveRoomId(null) }
    })
    return () => { active = false; subscription.unsubscribe() }
  }, [])

  useEffect(() => {
    const client = supabase
    if (!client || !session) return
    let active = true
    const loadProfile = async () => {
      const result = await client.from('profiles').select('id,username,avatar_url').eq('id', session.user.id).maybeSingle()
      if (!active) return
      if (result.error) { setError(result.error.message); return }
      if (!result.data) { setError('Your profile is still being set up. Please refresh in a moment.'); return }
      setProfile(result.data)
      await loadDashboard(session.user.id)
    }
    void loadProfile()
    return () => { active = false }
  }, [session, loadDashboard])

  useEffect(() => {
    const client = supabase
    if (!client || !session) return
    const channel = client.channel(`notifications-${session.user.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${session.user.id}` }, (payload) => {
        const row = payload.new as { message: string }
        setNotice(row.message)
        window.setTimeout(() => setNotice(''), 5000)
      }).subscribe()
    return () => { void client.removeChannel(channel) }
  }, [session])

  useEffect(() => {
    const client = supabase
    if (!client || !session) return
    const channel = client.channel(`dashboard-${session.user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'turns' }, () => { void loadDashboard(session.user.id) })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contributions' }, () => { void loadDashboard(session.user.id) })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'room_events' }, () => { void loadDashboard(session.user.id) })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'room_members' }, () => { void loadDashboard(session.user.id) })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, () => { void loadDashboard(session.user.id) })
      .subscribe()
    return () => { void client.removeChannel(channel) }
  }, [session, loadDashboard])

  const openRoom = (id: string) => { setActiveRoomId(id); setMobileNav(false) }
  const changePage = (next: Page) => { setActiveRoomId(null); setPage(next); setMobileNav(false) }

  if (!isConfigured) return <SetupScreen />
  if (!authReady) return <div className="loading-screen"><div className="loader" /><span>Getting your story ready…</span></div>
  if (!session) return <AuthScreen error={error} setError={setError} />

  return (
    <div className="app-shell">
      {mobileNav && <button className="nav-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
      <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <button className="brand" onClick={() => changePage('home')}><span className="brand-mark"><WandSparkles size={18} /></span><span>fable<span className="brand-period">.</span></span></button>
        <div className="workspace-label">YOUR SPACE</div>
        <nav className="primary-nav">
          <NavButton icon={<Zap size={17} />} label="Home" active={!activeRoomId && page === 'home'} onClick={() => changePage('home')} />
          <NavButton icon={<BookOpen size={17} />} label="My stories" active={!activeRoomId && page === 'stories'} onClick={() => changePage('stories')} count={stories.length || undefined} />
          <NavButton icon={<Plus size={17} />} label="Create a story" active={!activeRoomId && page === 'create'} onClick={() => changePage('create')} />
          <NavButton icon={<DoorOpen size={17} />} label="Join a story" active={!activeRoomId && page === 'join'} onClick={() => changePage('join')} />
        </nav>
        <div className="sidebar-section"><span className="workspace-label">YOUR STORIES</span><button className="tiny-action" onClick={() => changePage('create')} aria-label="Create a story"><Plus size={15} /></button></div>
        <div className="sidebar-stories">
          {stories.slice(0, 5).map(({ room }) => <button key={room.id} className={`sidebar-story ${activeRoomId === room.id ? 'active' : ''}`} onClick={() => openRoom(room.id)}><span className="story-dot" />{room.title}</button>)}
          {!stories.length && <span className="sidebar-empty">Your next story starts here.</span>}
        </div>
        <div className="sidebar-bottom">
          <button className={`profile-shortcut ${!activeRoomId && page === 'profile' ? 'active' : ''}`} onClick={() => changePage('profile')}><Avatar profile={profile} size="small" /><span className="profile-shortcut-copy"><strong>{profile?.username}</strong><small>View your profile</small></span><ChevronDown size={15} /></button>
          <button className="sidebar-icon-button" aria-label="Settings" onClick={() => changePage('settings')}><Settings2 size={17} /><span>Settings</span></button>
          <button className="sidebar-icon-button" aria-label="Log out" onClick={() => void supabase?.auth.signOut()}><LogOut size={17} /><span>Log out</span></button>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <button className="mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open menu"><Menu size={19} /></button>
          <div className="breadcrumb"><span>Fable</span><span className="breadcrumb-slash">/</span><strong>{activeRoomId ? 'Story room' : pageLabel(page)}</strong></div>
          <div className="topbar-right"><span className="online-indicator"><i /> Live stories</span><button className="icon-button notification-button" aria-label="Notifications"><Bell size={18} /></button><button className="topbar-avatar" onClick={() => changePage('profile')}><Avatar profile={profile} size="small" /></button></div>
        </header>
        <div className="page-content">
          {error && <div className="alert alert-error"><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss error"><X size={15} /></button></div>}
          {notice && <div className="toast"><Bell size={16} /><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss notification"><X size={15} /></button></div>}
          {activeRoomId
            ? <StoryRoom key={activeRoomId} roomId={activeRoomId} currentProfile={profile!} onBack={() => setActiveRoomId(null)} onError={setError} />
            : page === 'home' || page === 'stories'
              ? <Dashboard username={profile?.username ?? 'Storyteller'} currentUserId={profile?.id ?? ''} stories={stories} activity={activity} onOpen={openRoom} onCreate={() => changePage('create')} onJoin={() => changePage('join')} refresh={() => loadDashboard(session.user.id)} onlyStories={page === 'stories'} />
              : page === 'create'
                ? <CreateStory onCreated={(id) => { void loadDashboard(session.user.id); openRoom(id) }} onError={setError} />
                : page === 'join'
                  ? <JoinStory initialCode={new URLSearchParams(window.location.search).get('join') ?? ''} onJoined={(id) => { window.history.replaceState({}, '', window.location.pathname); void loadDashboard(session.user.id); openRoom(id) }} onError={setError} />
                  : page === 'profile'
                    ? <ProfilePage profile={profile!} userEmail={session.user.email ?? ''} onUpdated={setProfile} onError={setError} />
                    : <SettingsPage onError={setError} />}
        </div>
      </main>
    </div>
  )
}

function NavButton({ icon, label, active, onClick, count }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void; count?: number }) {
  return <button className={`nav-button ${active ? 'nav-active' : ''}`} onClick={onClick}><span className="nav-icon">{icon}</span><span>{label}</span>{count !== undefined && <span className="nav-count">{count}</span>}</button>
}

function SetupScreen() {
  return <div className="setup-screen"><div className="setup-card"><div className="brand setup-brand"><span className="brand-mark"><WandSparkles size={18} /></span><span>fable<span className="brand-period">.</span></span></div><div className="setup-icon"><Settings2 size={22} /></div><p className="eyebrow">ONE LAST THING</p><h1>Connect your story world</h1><p className="setup-copy">Add your Supabase project keys to turn on accounts, realtime rooms, and server-managed turns. Nothing is stored in this browser.</p><ol className="setup-steps"><li><span>1</span>Create a Supabase project and run <code>supabase/migrations/20261128000000_storytelling.sql</code>.</li><li><span>2</span>Copy <code>.env.example</code> to <code>.env.local</code>, then add your project URL and anon key.</li><li><span>3</span>Deploy to Vercel. Add the same environment variables in Project Settings.</li></ol><a className="button button-primary" href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Open Supabase <ArrowRight size={16} /></a></div></div>
}

function AuthScreen({ error, setError }: { error: string; setError: (message: string) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!supabase) return
    setError(''); setMessage(''); setBusy(true)
    const result = mode === 'login'
      ? await supabase.auth.signInWithPassword({ email, password })
      : await supabase.auth.signUp({ email, password, options: { data: { username: username.trim() } } })
    setBusy(false)
    if (result.error) { setError(result.error.message); return }
    if (mode === 'signup' && !result.data.session) setMessage('Check your email to confirm your account, then come back to sign in.')
  }
  return <div className="auth-page"><div className="auth-art"><div className="brand auth-brand"><span className="brand-mark"><WandSparkles size={18} /></span><span>fable<span className="brand-period">.</span></span></div><div className="art-copy"><span className="art-kicker"><Sparkles size={14} /> A LITTLE IMAGINATION GOES A LONG WAY</span><h1>Every great story<br />starts with <em>“what if?”</em></h1><p>Take turns. Pass the plot. See where your friends take it.</p><div className="floating-note note-one">✍️ &nbsp; once upon a midnight…</div><div className="floating-note note-two">🎨 &nbsp; add a little magic</div><div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" /><div className="art-sparkle sparkle-one">✳</div><div className="art-sparkle sparkle-two">✦</div><div className="art-sparkle sparkle-three">✧</div></div><div className="auth-art-footer">MADE FOR THE PLOT TWISTS.</div></div><div className="auth-form-side"><div className="auth-form-wrap"><p className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : 'YOUR STORY STARTS HERE'}</p><h2>{mode === 'login' ? 'Pick up where you left off.' : 'Let’s get you in the story.'}</h2><p className="muted">{mode === 'login' ? 'Your friends are waiting for your next chapter.' : 'Make an account and invite your favorite co-authors.'}</p>{error && <div className="alert alert-error">{error}<button onClick={() => setError('')} aria-label="Dismiss error"><X size={15} /></button></div>}{message && <div className="alert alert-success">{message}</div>}<form onSubmit={submit} className="form-stack">{mode === 'signup' && <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} minLength={3} maxLength={24} pattern="[a-zA-Z0-9_]+" placeholder="wordwizard" required autoComplete="username" /></label>}<label>Email address<input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="you@example.com" required autoComplete="email" /></label><label>Password<input value={password} onChange={(e) => setPassword(e.target.value)} type="password" minLength={8} placeholder="At least 8 characters" required autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label><button className="button button-primary auth-submit" disabled={busy}>{busy ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create my account'}<ArrowRight size={16} /></button></form><p className="auth-switch">{mode === 'login' ? 'New to Fable?' : 'Already have a Fable account?'} <button onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); setMessage('') }}>{mode === 'login' ? 'Create an account' : 'Sign in'}</button></p><p className="auth-footnote"><span><Check size={13} /></span> Your stories are private to the people you invite.</p></div></div></div>
}

function Dashboard({ username, currentUserId, stories, activity, onOpen, onCreate, onJoin, refresh, onlyStories }: {
  username: string; currentUserId: string; stories: StorySummary[]; activity: (RoomEvent & { room_title?: string })[]
  onOpen: (id: string) => void; onCreate: () => void; onJoin: () => void; refresh: () => void; onlyStories: boolean
}) {
  const [now, setNow] = useState(initialNow)
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer) }, [])
  const activeStories = stories.filter((s) => s.room.status === 'in_progress')
  const completedStories = stories.filter((s) => s.room.status === 'completed')
  return <div className="dashboard-page">
    {!onlyStories && <section className="welcome-banner"><div className="welcome-copy"><span className="eyebrow"><Sparkles size={13} /> YOUR STORYVERSE, YOUR RULES</span><h1>Hey, {username}<span className="wave"> ✨</span></h1><p>Ready to make something wonderfully unexpected?</p><div className="welcome-actions"><button className="button button-light" onClick={onCreate}><Plus size={16} /> Start a story</button><button className="button button-outline-light" onClick={onJoin}><DoorOpen size={16} /> Join with code</button></div></div><div className="welcome-illustration" aria-hidden="true"><div className="moon" /><span className="star star-a">✦</span><span className="star star-b">✧</span><span className="star star-c">✳</span><div className="book-art"><div className="book-page"><span>chapter<br />one</span><i>✳</i></div></div><div className="orbit-dot" /></div></section>}
    <div className="section-heading"><div><p className="eyebrow">{onlyStories ? 'ALL THE WORLDS YOU’RE IN' : 'BACK TO THE PLOT'}</p><h2>{onlyStories ? 'My stories' : 'Your stories'}</h2></div><div className="heading-actions"><span className="story-count">{activeStories.length} in progress</span><button className="icon-button refresh-button" onClick={refresh} title="Refresh stories"><MoreHorizontal size={19} /></button></div></div>
    {!onlyStories && <div className="quick-stats"><div className="stat-card"><span className="stat-icon violet"><BookOpen size={17} /></span><div><strong>{activeStories.length}</strong><span>stories in progress</span></div></div><div className="stat-card"><span className="stat-icon blue"><Users size={17} /></span><div><strong>{stories.reduce((sum, story) => sum + story.members.length, 0)}</strong><span>storytellers together</span></div></div><div className="stat-card"><span className="stat-icon orange"><Sparkles size={17} /></span><div><strong>{completedStories.length}</strong><span>finished stories</span></div></div></div>}
    {stories.length ? <div className="story-grid">{(onlyStories ? stories : activeStories).map((story, index) => <StoryCard key={story.room.id} summary={story} now={now} currentUserId={currentUserId} index={index} onClick={() => onOpen(story.room.id)} />)}
      {completedStories.length > 0 && <div className="completed-row"><span>COMPLETED</span><div className="completed-list">{completedStories.map((item) => <button key={item.room.id} onClick={() => onOpen(item.room.id)}><Check size={15} />{item.room.title}<ArrowRight size={14} /></button>)}</div></div>}
    </div> : <EmptyStories onCreate={onCreate} onJoin={onJoin} />}
    {!onlyStories && <div className="lower-grid"><section className="activity-card"><div className="activity-heading"><div><p className="eyebrow">THE LATEST</p><h3>Story activity</h3></div><span className="live-pill"><i /> LIVE</span></div>{activity.length ? <div className="activity-list">{activity.slice(0, 5).map((event) => <ActivityItem key={event.id} event={event} now={now} />)}</div> : <p className="activity-empty">The first plot twist is yours to write.</p>}</section><aside className="prompt-card"><span className="prompt-icon"><WandSparkles size={17} /></span><p className="eyebrow">A LITTLE INSPIRATION</p><h3>“The map was never meant to lead here.”</h3><span className="prompt-caption">A first line, a drawing, or both. Your move.</span><button onClick={onCreate}>Start a story <ArrowRight size={15} /></button></aside></div>}
  </div>
}

function StoryCard({ summary, now, currentUserId, index, onClick }: { summary: StorySummary; now: number; currentUserId: string; index: number; onClick: () => void }) {
  const { room, turn, members } = summary
  const current = members.find((member) => member.user_id === turn?.user_id)
  return <button className={`story-card story-tint-${index % 4}`} onClick={onClick}>
    <div className="story-card-top"><span className={`status-tag ${room.status === 'completed' ? 'status-complete' : ''}`}><i />{room.status === 'completed' ? 'Completed' : 'In progress'}</span><ArrowDownRight className="story-arrow" size={18} /></div>
    <div className="story-card-title"><span className={`story-emoji story-emoji-${index % 4}`}>{['✳', '☾', '✿', '✦'][index % 4]}</span><div><h3>{room.title}</h3><p>{room.description || 'A story without a map.'}</p></div></div>
    <div className="story-next-turn"><span className="next-turn-avatar"><Avatar profile={current?.profile} size="small" /></span><span className="next-turn-copy"><small>{current?.user_id === currentUserId ? 'YOUR TURN' : 'UP NEXT'}</small><strong>{current?.user_id === currentUserId ? 'It’s your turn' : current?.profile.username ?? 'Waiting for players'}</strong></span><span className="turn-time"><Clock3 size={13} />{turn ? formatRemaining(turn.deadline_at, now) : '—'}</span></div>
    <div className="story-card-footer"><div className="avatar-stack">{members.slice(0, 4).map((member) => <Avatar key={member.user_id} profile={member.profile} size="small" />)}{members.length > 4 && <span className="avatar-overflow">+{members.length - 4}</span>}</div><span>{members.length} {members.length === 1 ? 'storyteller' : 'storytellers'}</span><span className="story-mode">{room.contribution_mode === 'both' ? '✍︎ + ✎' : room.contribution_mode === 'draw' ? '✎ Draw' : '✍ Write'}</span></div>
  </button>
}

function EmptyStories({ onCreate, onJoin }: { onCreate: () => void; onJoin: () => void }) {
  return <div className="empty-stories"><div className="empty-illustration"><div className="empty-page"><span>?</span><i>✦</i></div><span className="empty-spark">✳</span><span className="empty-spark two">✧</span></div><p className="eyebrow">A BLANK PAGE IS FULL OF POSSIBILITIES</p><h3>Your next favorite story starts here.</h3><p>Start a new adventure with friends or join one that’s already unfolding.</p><div><button className="button button-primary" onClick={onCreate}><Plus size={16} /> Create a story</button><button className="button button-quiet" onClick={onJoin}>Join with a code <ArrowRight size={15} /></button></div></div>
}

function ActivityItem({ event, now }: { event: RoomEvent & { room_title?: string }; now: number }) {
  const verb = ({ contribution: 'added a new chapter to', drawing: 'added a drawing to', turn_skipped: 'missed a turn in', member_joined: 'joined' } as Record<string, string>)[event.event_type] ?? 'updated'
  const time = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  const minutes = Math.round((new Date(event.created_at).getTime() - now) / 60_000)
  return <div className="activity-item"><span className="activity-symbol">{event.event_type === 'drawing' ? '🎨' : event.event_type === 'turn_skipped' ? '⏭' : event.event_type === 'member_joined' ? '👋' : '✍️'}</span><div><p><strong>{event.profile?.username ?? 'A storyteller'}</strong> {verb} <strong>{event.room_title ?? 'a story'}</strong></p><span>{time.format(minutes, 'minute')}</span></div></div>
}

function CreateStory({ onCreated, onError }: { onCreated: (id: string) => void; onError: (message: string) => void }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [hours, setHours] = useState('24')
  const [mode, setMode] = useState<'write' | 'draw' | 'both'>('both')
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!supabase) return
    onError(''); setBusy(true)
    const result = await supabase.rpc('create_story_room', { p_title: title.trim(), p_description: description.trim() || null, p_turn_hours: Number(hours), p_contribution_mode: mode })
    setBusy(false)
    if (result.error) { onError(result.error.message); return }
    onCreated(result.data as string)
  }
  const modes = [
    { value: 'write', name: 'Words only', description: 'Take turns writing a paragraph.' },
    { value: 'draw', name: 'Drawings only', description: 'Tell your story one sketch at a time.' },
    { value: 'both', name: 'A little of both', description: 'Let each turn switch between words and art.' },
  ] as const
  return <div className="form-page"><div className="form-page-header"><span className="eyebrow"><Sparkles size={13} /> THE BEGINNING OF SOMETHING</span><h1>Start a new story.</h1><p>Set the scene. Your friends will help write the rest.</p></div><form className="create-form" onSubmit={submit}><div className="form-section"><span className="form-section-number">01</span><div className="form-section-body"><h3>Set the scene</h3><label>Story title<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={64} placeholder="e.g. The Last Train to Elsewhere" required /></label><label>A little context <span className="optional">(optional)</span><textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={240} placeholder="A tiny hint about where this might go…" rows={3} /></label></div></div><div className="form-section"><span className="form-section-number">02</span><div className="form-section-body"><h3>Choose your playground</h3><div className="mode-options">{modes.map(({ value, name, description }) => <button type="button" className={`mode-option ${mode === value ? 'mode-selected' : ''}`} key={value} onClick={() => setMode(value)}><span className="mode-option-icon">{value === 'write' ? <FileText size={18} /> : value === 'draw' ? <Palette size={18} /> : <Sparkles size={18} />}</span><span><strong>{name}</strong><small>{description}</small></span><span className="radio-dot">{mode === value && <i />}</span></button>)}</div></div></div><div className="form-section"><span className="form-section-number">03</span><div className="form-section-body"><h3>Give turns room to breathe</h3><label>Time per turn<select value={hours} onChange={(e) => setHours(e.target.value)}>{[1, 6, 12, 24, 48, 72].map((n) => <option key={n} value={n}>{n === 24 ? '24 hours (a day)' : `${n} ${n === 1 ? 'hour' : 'hours'}`}</option>)}</select></label><p className="field-note"><Clock3 size={14} /> The server keeps time, even while everyone’s offline.</p></div></div><div className="create-form-footer"><button type="submit" className="button button-primary" disabled={busy || !title.trim()}>{busy ? 'Creating your room…' : 'Create my story'}<ArrowRight size={16} /></button><span>Invite friends with a private story code.</span></div></form></div>
}

function JoinStory({ initialCode, onJoined, onError }: { initialCode: string; onJoined: (id: string) => void; onError: (message: string) => void }) {
  const [code, setCode] = useState(initialCode.toUpperCase())
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!supabase) return
    onError(''); setBusy(true)
    const result = await supabase.rpc('join_story_room', { p_invite_code: code.trim().toUpperCase() })
    setBusy(false)
    if (result.error) { onError(result.error.message); return }
    onJoined(result.data as string)
  }
  return <div className="join-page"><div className="join-card"><div className="join-art"><span>✦</span><span>✧</span><span>✳</span><div className="join-book">📖</div><div className="join-confetti">✦ &nbsp; ✿ &nbsp; ✧</div></div><p className="eyebrow">SOMEONE SAVED YOU A SEAT</p><h1>Join the story.</h1><p>Enter the invite code your friend shared with you. Your next chapter is waiting.</p><form onSubmit={submit}><label htmlFor="invite-code">INVITE CODE</label><input id="invite-code" className="invite-input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))} maxLength={8} placeholder="E.G. MOON7X" required /><button className="button button-primary" disabled={busy || code.length < 6}>{busy ? 'Finding your story…' : 'Join this story'}<ArrowRight size={16} /></button></form><span className="join-secure"><span>✦</span> Only people with your code can join.</span></div></div>
}

function ProfilePage({ profile, userEmail, onUpdated, onError }: { profile: Profile; userEmail: string; onUpdated: (profile: Profile) => void; onError: (message: string) => void }) {
  const [username, setUsername] = useState(profile.username)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const avatarRef = useRef<HTMLInputElement>(null)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!supabase || username.trim() === profile.username) return
    setBusy(true); onError('')
    const result = await supabase.from('profiles').update({ username: username.trim() }).eq('id', profile.id).select('id,username,avatar_url').single()
    setBusy(false)
    if (result.error) { onError(result.error.message.includes('profiles_username_key') ? 'That username is already taken. Try another one.' : result.error.message); return }
    onUpdated(result.data); setSaved(true); window.setTimeout(() => setSaved(false), 3000)
  }
  const uploadAvatar = async (file?: File) => {
    if (!file || !supabase) return
    if (!file.type.startsWith('image/') || file.size > 3 * 1024 * 1024) { onError('Choose an image under 3 MB.'); return }
    setAvatarUploading(true); onError('')
    const ext = file.name.split('.').pop()?.toLowerCase() || 'png'
    const path = `${profile.id}/${crypto.randomUUID()}.${ext}`
    const uploaded = await supabase.storage.from('profile-avatars').upload(path, file, { upsert: false })
    if (uploaded.error) { setAvatarUploading(false); onError(uploaded.error.message); return }
    const avatar_url = supabase.storage.from('profile-avatars').getPublicUrl(path).data.publicUrl
    const updated = await supabase.from('profiles').update({ avatar_url }).eq('id', profile.id).select('id,username,avatar_url').single()
    setAvatarUploading(false)
    if (updated.error) { onError(updated.error.message); return }
    onUpdated(updated.data); setSaved(true); window.setTimeout(() => setSaved(false), 3000)
  }
  return <div className="profile-page"><div className="profile-header"><span className="eyebrow">YOUR LITTLE CORNER OF THE STORYVERSE</span><h1>Your profile.</h1><p>Put a face (or a favorite character) to your name.</p></div><section className="profile-card"><div className="profile-avatar-area"><div className="profile-avatar-large"><Avatar profile={profile} size="large" /><button className="avatar-edit" onClick={() => avatarRef.current?.click()} title="Upload profile picture"><Upload size={15} /></button></div><div><strong>Your story portrait</strong><span>JPG, PNG or WebP. 3 MB max.</span><button className="text-button" onClick={() => avatarRef.current?.click()} disabled={avatarUploading}>{avatarUploading ? 'Uploading…' : 'Upload a photo'}</button><input ref={avatarRef} type="file" accept="image/*" hidden onChange={(e) => { void uploadAvatar(e.target.files?.[0]); e.target.value = '' }} /></div></div><form className="profile-form" onSubmit={save}><label>YOUR USERNAME<div className="input-prefix"><span>@</span><input value={username} onChange={(e) => setUsername(e.target.value)} minLength={3} maxLength={24} pattern="[a-zA-Z0-9_]+" required /></div><small>Letters, numbers, and underscores. Everyone in your story rooms can see it.</small></label><label>EMAIL ADDRESS<input value={userEmail} readOnly /></label><div className="profile-form-footer"><span>{saved && <><Check size={15} /> Saved. Looking good.</>}</span><button className="button button-primary" disabled={busy || username.trim() === profile.username}>{busy ? 'Saving…' : 'Save changes'}<Check size={15} /></button></div></form></section></div>
}

function SettingsPage({ onError }: { onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const exportStories = async () => {
    if (!supabase) return
    setBusy(true); onError('')
    const membership = await supabase.from('room_members').select('room_id').eq('is_active', true)
    if (membership.error) { setBusy(false); onError(membership.error.message); return }
    const ids = membership.data.map((item) => item.room_id)
    const result = ids.length ? await supabase.from('contributions').select('*,rooms(title)').in('room_id', ids).order('created_at') : { data: [], error: null }
    setBusy(false)
    if (result.error) { onError(result.error.message); return }
    const blob = new Blob([JSON.stringify(result.data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = 'my-fable-stories.json'; a.click(); URL.revokeObjectURL(url)
    setDone(true); window.setTimeout(() => setDone(false), 2500)
  }
  return <div className="settings-page"><div className="profile-header"><span className="eyebrow">A FEW HOUSEKEEPING BITS</span><h1>Settings.</h1><p>Your stories, your rules. You can always leave a story without changing whose turn it is.</p></div><section className="setting-card"><div className="setting-icon"><FileText size={19} /></div><div><h3>Your story archive</h3><p>Download a copy of every contribution from stories you’re part of.</p></div><button className="button button-secondary" onClick={() => void exportStories()} disabled={busy}>{busy ? 'Preparing…' : done ? 'Downloaded' : 'Export stories'}<ArrowRight size={15} /></button></section><div className="settings-note"><Clock3 size={16} /><p><strong>Turns keep their place.</strong> Logging out, refreshing, or closing this tab never skips a turn. Only a submitted contribution or its server-side deadline advances the story.</p></div><button className="button button-quiet signout-button" onClick={() => void supabase?.auth.signOut()}><LogOut size={16} /> Sign out</button></div>
}

function StoryRoom({ roomId, currentProfile, onBack, onError }: { roomId: string; currentProfile: Profile; onBack: () => void; onError: (message: string) => void }) {
  const [room, setRoom] = useState<Room | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [turn, setTurn] = useState<Turn | null>(null)
  const [contributions, setContributions] = useState<Contribution[]>([])
  const [events, setEvents] = useState<RoomEvent[]>([])
  const [now, setNow] = useState(initialNow)
  const [loading, setLoading] = useState(true)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showMembers, setShowMembers] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [completeBusy, setCompleteBusy] = useState(false)
  const current = members.find((member) => member.user_id === turn?.user_id)
  const isMyTurn = room?.status === 'in_progress' && turn?.user_id === currentProfile.id && turn.status === 'active' && new Date(turn.deadline_at).getTime() > now

  const refresh = useCallback(async () => {
    if (!supabase) return
    const roomResult = await supabase.from('rooms').select('*').eq('id', roomId).single()
    if (roomResult.error) { onError(roomResult.error.message); setLoading(false); return }
    const [memberResult, turnResult, contributionResult, eventResult] = await Promise.all([
      supabase.from('room_members').select('user_id,turn_position,role,is_active,profiles(id,username,avatar_url)').eq('room_id', roomId).eq('is_active', true).order('turn_position'),
      supabase.from('turns').select('*').eq('room_id', roomId).eq('status', 'active').order('turn_number', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('contributions').select('id,turn_number,user_id,kind,body,image_path,created_at,profiles(id,username,avatar_url)').eq('room_id', roomId).order('turn_number'),
      supabase.from('room_events').select('id,event_type,created_at,user_id,turn_number,profiles(id,username,avatar_url)').eq('room_id', roomId).order('created_at', { ascending: false }),
    ])
    const failed = [memberResult, turnResult, contributionResult, eventResult].find((result) => result.error)
    if (failed?.error) { onError(failed.error.message); setLoading(false); return }
    setRoom(roomResult.data as Room)
    setMembers((memberResult.data ?? []).map((raw) => { const item = raw as unknown as Member & { profiles: Profile }; return { ...item, profile: item.profiles } }))
    setTurn(turnResult.data as Turn | null)
    const rows = (contributionResult.data ?? []).map((raw) => { const item = raw as unknown as Contribution & { profiles: Profile }; return { ...item, profile: item.profiles } })
    const signed = await Promise.all(rows.map(async (item) => {
      if (!item.image_path || !supabase) return item
      const image = await supabase.storage.from('story-drawings').createSignedUrl(item.image_path, 3600)
      return { ...item, signedUrl: image.data?.signedUrl }
    }))
    setContributions(signed)
    setEvents((eventResult.data ?? []).map((raw) => {     const item = raw as unknown as RoomEvent & { profiles: Profile }; return { ...item, profile: item.profiles } }))
    setLoading(false)
  }, [roomId, onError])

  useEffect(() => {
    const initialLoad = window.setTimeout(() => { void refresh() }, 0)
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    const channel = supabase?.channel(`story-room-${roomId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'turns', filter: `room_id=eq.${roomId}` }, () => { void refresh() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contributions', filter: `room_id=eq.${roomId}` }, () => { void refresh() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'room_events', filter: `room_id=eq.${roomId}` }, () => { void refresh() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'room_members', filter: `room_id=eq.${roomId}` }, () => { void refresh() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` }, () => { void refresh() })
      .subscribe()
    return () => { window.clearTimeout(initialLoad); window.clearInterval(timer); if (channel) void supabase?.removeChannel(channel) }
  }, [roomId, refresh])

  const copyInvite = async () => {
    if (!room) return
    await navigator.clipboard.writeText(`${window.location.origin}/?join=${room.invite_code}`)
    setCopied(true); window.setTimeout(() => setCopied(false), 2200)
  }
  const completeStory = async () => {
    if (!supabase || !room || !window.confirm('Mark this story as completed?')) return
    setCompleteBusy(true)
    const result = await supabase.rpc('set_story_status', { p_room_id: roomId, p_status: room.status === 'completed' ? 'in_progress' : 'completed' })
    setCompleteBusy(false)
    if (result.error) { onError(result.error.message); return }
    void refresh()
  }
  const leaveRoom = async () => {
    if (!supabase || !window.confirm('Leave this story? Your turn stays in the same place.')) return
    const result = await supabase.rpc('leave_story_room', { p_room_id: roomId })
    if (result.error) { onError(result.error.message); return }
    onBack()
  }

  if (loading) return <div className="room-loading"><div className="loader" /><span>Opening the story room…</span></div>
  if (!room) return <div className="empty-state"><p>This story room isn’t available.</p><button className="button button-secondary" onClick={onBack}>Back to stories</button></div>
  const remaining = turn ? formatRemaining(turn.deadline_at, now) : '—'
  return <div className="room-page">
    <div className="room-heading"><button className="back-link" onClick={onBack}><ArrowLeft size={15} /> All stories</button>    <div className="room-heading-main"><div><div className="room-overline"><span className="status-tag"><i />{room.status === 'completed' ? 'Completed' : 'In progress'}</span><span className="room-code"><span>ROOM</span> {room.invite_code}</span></div><h1>{room.title}</h1>{room.description && <p>{room.description}</p>}</div><div className="room-actions"><button className="button button-secondary" onClick={() => setInviteOpen(true)}><Users size={16} /> Invite friends</button><button className="icon-button" title="Room settings" onClick={() => setSettingsOpen(true)}><Settings2 size={17} /></button><button className="icon-button" title={room.status === 'completed' ? 'Reopen story' : 'Complete story'} onClick={() => void completeStory()} disabled={completeBusy}>{room.status === 'completed' ? <ArrowRight size={17} /> : <Check size={17} />}</button><button className="icon-button" title="Leave story" onClick={() => void leaveRoom()}><DoorOpen size={17} /></button></div></div></div>
    <section className={`turn-banner ${isMyTurn ? 'my-turn-banner' : ''}`}><div className="turn-banner-icon">{isMyTurn ? <Sparkles size={20} /> : <Clock3 size={20} />}</div><div className="turn-banner-copy"><span className="eyebrow">{isMyTurn ? 'YOUR MOMENT IS NOW' : 'THE STORY IS IN GOOD HANDS'}</span><h2>{isMyTurn ? 'You’re up next.' : <>{current?.profile.username ?? 'Waiting for a storyteller'} <span>has the next turn</span></>}</h2><p>{isMyTurn ? `Your ${turn?.mode === 'draw' ? 'drawing' : 'writing'} turn is waiting. Take your time.` : turn ? `The story moves on when they share, or when their timer runs out.` : 'Invite a friend and start writing together.'}</p></div><div className="turn-banner-timer"><span><Clock3 size={14} /> TIME LEFT</span><strong>{remaining}</strong><small>Turns last {room.turn_hours} hours</small></div></section>
    <div className="room-layout"><section className="timeline-column"><div className="timeline-heading"><div><p className="eyebrow">THE STORY SO FAR</p><h2>One turn at a time.</h2></div><span>{contributions.length} {contributions.length === 1 ? 'chapter' : 'chapters'}</span></div>
      <div className="timeline">
        {contributions.length === 0 && !events.some((event) => event.event_type === 'turn_skipped') && <div className="timeline-empty"><span>✧</span><h3>The first page is still blank.</h3><p>When the storyteller takes their turn, their contribution will appear here.</p></div>}
          {[...contributions.map((item) => ({ type: 'contribution' as const, turn_number: item.turn_number, item })), ...events.filter((event) => event.event_type === 'turn_skipped').map((event) => ({ type: 'skip' as const, turn_number: event.turn_number ?? 0, item: event }))].sort((a, b) => a.turn_number - b.turn_number).map((entry) => entry.type === 'skip'
            ? <article className="skipped-event" key={entry.item.id}><span className="skip-icon"><Timer size={15} /></span><span><strong>{entry.item.profile?.username ?? 'A storyteller'}’s turn was skipped</strong><small>Their time ran out, so the story kept moving.</small></span><time>{new Date(entry.item.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time></article>
            : <article className={`contribution contribution-${entry.item.kind}`} key={entry.item.id}><div className="contribution-rail"><Avatar profile={entry.item.profile} size="normal" /><span className="rail-line" /></div><div className="contribution-card"><div className="contribution-meta"><div><strong>{entry.item.profile.username}</strong><span className="contribution-kind">{entry.item.kind === 'draw' ? <><Palette size={12} /> Illustration</> : <><FileText size={12} /> Chapter</>}</span></div><span>#{String(entry.item.turn_number).padStart(2, '0')} <i>·</i> {new Date(entry.item.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></div>{entry.item.kind === 'draw' ? entry.item.signedUrl ? <img className="contribution-drawing" src={entry.item.signedUrl} alt={`Drawing by ${entry.item.profile.username}`} /> : <div className="drawing-placeholder">Drawing unavailable</div> : <p className="contribution-body">{entry.item.body}</p>}</div></article>)}
      </div>
      {turn && isMyTurn && room.status !== 'completed' && <ContributionEditor roomId={room.id} turn={turn} mode={turn.mode} userId={currentProfile.id} onSubmitted={() => { void refresh() }} onError={onError} />}
      {turn && !isMyTurn && turn.user_id === currentProfile.id && <div className="waiting-editor"><span className="waiting-dots"><i /><i /><i /></span><div><strong>Your turn deadline has passed.</strong><p>The server is recording the skip and moving the story to its next storyteller.</p></div></div>}
      {turn && !isMyTurn && turn.user_id !== currentProfile.id && <div className="waiting-editor"><span className="waiting-dots"><i /><i /><i /></span><div><strong>The next words are on their way.</strong><p>When {current?.profile.username ?? 'your friend'} takes their turn, it’ll appear right here.</p></div><div className="waiting-avatars">{members.slice(0, 4).map((member) => <Avatar key={member.user_id} profile={member.profile} size="small" />)}</div></div>}
      {room.status === 'completed' && <div className="completed-banner"><span>✦</span><div><strong>And that’s a wrap.</strong><p>This story is complete. An admin can reopen it from the room menu.</p></div></div>}
    </section>
    <aside className="room-sidebar"><section className="players-card"><div className="players-card-heading"><div><p className="eyebrow">THE CAST</p><h3>Storytellers <span>{members.length}</span></h3></div><button className="icon-button" onClick={() => setShowMembers((value) => !value)} aria-label="Toggle storytellers"><ChevronDown size={17} /></button></div><div className="turn-order">{members.map((member, index) => <div key={member.user_id} className={`member-row ${member.user_id === turn?.user_id ? 'member-current' : ''}`}><span className="member-order">{String(index + 1).padStart(2, '0')}</span><Avatar profile={member.profile} size="small" /><div className="member-copy"><strong>{member.profile.username}{member.user_id === currentProfile.id ? <small>YOU</small> : null}</strong><span>{member.role === 'owner' ? 'Story creator' : 'Storyteller'}</span></div>{member.role === 'owner' && <Crown size={14} className="member-crown" />}{member.user_id === turn?.user_id && <span className="member-turn-pill">UP</span>}</div>)}</div>{showMembers && <MemberManagement members={members} roomId={roomId} currentProfile={currentProfile} onChanged={() => { void refresh() }} onError={onError} />}</section><section className="room-info-card"><p className="eyebrow">THE HOUSE RULES</p><div className="room-info-line"><span><Clock3 size={14} /> Turn length</span><strong>{room.turn_hours} hours</strong></div><div className="room-info-line"><span><Palette size={14} /> Story style</span><strong>{room.contribution_mode === 'both' ? 'Words + art' : room.contribution_mode === 'draw' ? 'Drawings' : 'Writing'}</strong></div><div className="room-info-line"><span><Users size={14} /> Turn order</span><strong>Fixed & fair</strong></div></section><section className="invite-mini-card"><span className="invite-mini-icon"><MessageCircle size={16} /></span><h3>More friends, more plot twists.</h3><p>Invite a friend to add their voice to this story.</p><button onClick={() => setInviteOpen(true)}>Copy invite link <ArrowRight size={14} /></button></section></aside></div>
    <div className="room-activity"><span className="eyebrow">ROOM ACTIVITY</span><div>{events.slice(0, 5).map((event) => <span key={event.id}><i />{event.event_type.replaceAll('_', ' ')} <small>{new Date(event.created_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</small></span>)}</div></div>
    {inviteOpen && <div className="modal-backdrop" onClick={() => setInviteOpen(false)}><div className="invite-modal" onClick={(event) => event.stopPropagation()}><button className="modal-close" onClick={() => setInviteOpen(false)} aria-label="Close"><X size={18} /></button><span className="invite-modal-icon"><Users size={20} /></span><p className="eyebrow">GATHER YOUR STORYTELLERS</p><h2>Every good story gets better with friends.</h2><p>Share this private invite code or send the link straight to your group chat.</p><div className="invite-code-box"><div><small>YOUR STORY CODE</small><strong>{room.invite_code}</strong></div><button className="button button-secondary" onClick={() => { void navigator.clipboard.writeText(room.invite_code); setCopied(true); window.setTimeout(() => setCopied(false), 2000) }}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copied' : 'Copy code'}</button></div><button className="button button-primary invite-link-button" onClick={() => void copyInvite()}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Invite link copied!' : 'Copy invite link'}</button><span className="invite-footnote">Anyone with the code can join this story.</span></div></div>}
    {settingsOpen && <RoomSettingsModal room={room} onClose={() => setSettingsOpen(false)} onSaved={() => { setSettingsOpen(false); void refresh() }} onError={onError} />}
  </div>
}

function RoomSettingsModal({ room, onClose, onSaved, onError }: { room: Room; onClose: () => void; onSaved: () => void; onError: (message: string) => void }) {
  const [title, setTitle] = useState(room.title)
  const [description, setDescription] = useState(room.description ?? '')
  const [hours, setHours] = useState(String(room.turn_hours))
  const [mode, setMode] = useState(room.contribution_mode)
  const [busy, setBusy] = useState(false)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!supabase) return
    setBusy(true)
    const result = await supabase.rpc('update_story_settings', { p_room_id: room.id, p_title: title.trim(), p_description: description.trim() || null, p_turn_hours: Number(hours), p_contribution_mode: mode })
    setBusy(false)
    if (result.error) { onError(result.error.message); return }
    onSaved()
  }
  return <div className="modal-backdrop" onClick={onClose}><form className="room-settings-modal" onSubmit={(event) => { event.stopPropagation(); void save(event) }} onClick={(event) => event.stopPropagation()}><button type="button" className="modal-close" onClick={onClose} aria-label="Close"><X size={18} /></button><p className="eyebrow">THE STORY BEHIND THE STORY</p><h2>Room settings</h2><p className="settings-modal-copy">Only the story creator can change these settings. New turn lengths and styles apply from the next turn.</p><label>STORY TITLE<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={64} required /></label><label>DESCRIPTION<textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={240} rows={3} /></label><div className="settings-two-fields"><label>HOURS PER TURN<select value={hours} onChange={(event) => setHours(event.target.value)}>{[1, 6, 12, 24, 48, 72].map((value) => <option key={value} value={value}>{value} hours</option>)}</select></label><label>STORY STYLE<select value={mode} onChange={(event) => setMode(event.target.value as Room['contribution_mode'])}><option value="both">Writing + drawing</option><option value="write">Writing only</option><option value="draw">Drawing only</option></select></label></div><button className="button button-primary settings-save" disabled={busy}>{busy ? 'Saving settings…' : 'Save room settings'}<Check size={15} /></button></form></div>
}

function MemberManagement({ members, roomId, currentProfile, onChanged, onError }: { members: Member[]; roomId: string; currentProfile: Profile; onChanged: () => void; onError: (message: string) => void }) {
  const [busyId, setBusyId] = useState('')
  const remove = async (member: Member) => {
    if (!supabase || !window.confirm(`Remove ${member.profile.username} from this room?`)) return
    setBusyId(member.user_id)
    const result = await supabase.rpc('remove_story_member', { p_room_id: roomId, p_user_id: member.user_id })
    setBusyId('')
    if (result.error) { onError(result.error.message); return }
    onChanged()
  }
  const isOwner = members.some((member) => member.user_id === currentProfile.id && member.role === 'owner')
  return <div className="member-manage">{isOwner && members.filter((member) => member.user_id !== currentProfile.id).map((member) => <button key={member.user_id} onClick={() => void remove(member)} disabled={busyId === member.user_id}><Trash2 size={13} />{busyId === member.user_id ? 'Removing…' : `Remove ${member.profile.username}`}</button>)}<span>Members keep their place in the turn order if they leave.</span></div>
}

function ContributionEditor({ roomId, turn, mode, userId, onSubmitted, onError }: { roomId: string; turn: Turn; mode: 'write' | 'draw'; userId: string; onSubmitted: () => void; onError: (message: string) => void }) {
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [draftLoaded, setDraftLoaded] = useState(false)
  const [imagePath, setImagePath] = useState('')
  const [imageSaved, setImageSaved] = useState(false)
  const draftTimer = useRef<number | null>(null)
  useEffect(() => {
    let active = true
    const loadDraft = async () => {
      if (!supabase) return
      const result = await supabase.from('story_drafts').select('content').eq('room_id', roomId).maybeSingle()
      if (result.error) onError(result.error.message)
      if (active && result.data) {
        if (typeof result.data.content === 'string') setBody(result.data.content)
        else if (result.data.content && typeof result.data.content === 'object' && 'image_path' in result.data.content) setImagePath(String(result.data.content.image_path))
      }
      if (active) setDraftLoaded(true)
    }
    void loadDraft()
    return () => { active = false; if (draftTimer.current) window.clearTimeout(draftTimer.current) }
  }, [roomId, onError])

  const saveTextDraft = (value: string) => {
    setBody(value)
    if (draftTimer.current) window.clearTimeout(draftTimer.current)
    draftTimer.current = window.setTimeout(async () => {
      await persistTextDraft(value)
    }, 650)
  }
  const persistTextDraft = async (value: string) => {
    if (!supabase) return
    if (draftTimer.current) { window.clearTimeout(draftTimer.current); draftTimer.current = null }
    setSaving(true)
    const result = await supabase.rpc('save_story_draft', { p_room_id: roomId, p_content: value })
    setSaving(false)
    if (result.error) onError(result.error.message)
  }
  const saveImageDraft = async (file: Blob): Promise<boolean> => {
    if (!supabase) return false
    const path = `${roomId}/${userId}/draft-${turn.turn_number}.png`
    setSaving(true)
    const upload = await supabase.storage.from('story-drawings').upload(path, file, { upsert: true, contentType: 'image/png' })
    if (upload.error) { setSaving(false); onError(upload.error.message); return false }
    const result = await supabase.rpc('save_story_draft', { p_room_id: roomId, p_content: { image_path: path } })
    setSaving(false)
    if (result.error) { onError(result.error.message); return false }
    setImagePath(path); setImageSaved(true); window.setTimeout(() => setImageSaved(false), 1200)
    return true
  }
  const submit = async (drawingPath?: string) => {
    if (!supabase) return
    if (draftTimer.current) { window.clearTimeout(draftTimer.current); draftTimer.current = null }
    setSubmitting(true); onError('')
    const result = await supabase.rpc('submit_story_contribution', { p_room_id: roomId, p_kind: mode, p_body: mode === 'write' ? body.trim() : null, p_image_path: mode === 'draw' ? drawingPath ?? imagePath : null })
    setSubmitting(false)
    if (result.error) { onError(result.error.message); return }
    const payload = result.data as { skipped?: boolean }
    if (payload?.skipped) { onError('Your turn deadline passed. The server recorded a skipped turn and advanced the story.'); onSubmitted(); return }
    onSubmitted()
  }
  if (!draftLoaded) return <div className="editor-loading"><div className="loader" /><span>Restoring your draft…</span></div>
  return <section className="contribution-editor"><div className="editor-topline"><span className="editor-turn-badge">{mode === 'draw' ? <Palette size={13} /> : <FileText size={13} />}{mode === 'draw' ? 'YOUR DRAWING TURN' : 'YOUR WRITING TURN'}</span><span className="draft-status">{saving ? <><span className="saving-dot" /> Saving draft…</> : mode === 'draw' && imageSaved ? <><Check size={13} /> Draft saved</> : <><Check size={13} /> Draft saves automatically</>}</span></div>        {mode === 'write' ? <><label className="visually-hidden" htmlFor="story-draft">Your story paragraph</label><textarea id="story-draft" className="story-textarea" value={body} onChange={(e) => saveTextDraft(e.target.value)} onBlur={() => { if (draftTimer.current) void persistTextDraft(body) }} placeholder="The next part of the story is yours to tell…" maxLength={4000} /><div className="editor-footer"><span>{body.length}/4000 characters · Your draft is private until you submit.</span><button className="button button-primary" onClick={() => void submit()} disabled={submitting || !body.trim()}>{submitting ? 'Adding your chapter…' : 'Add to the story'}<Send size={15} /></button></div></> : <DrawingEditor roomId={roomId} userId={userId} turnNumber={turn.turn_number} path={imagePath} onSave={saveImageDraft} onSubmit={(path) => void submit(path)} onError={onError} busy={submitting} />}
  </section>
}

function DrawingEditor({ roomId, userId, turnNumber, path, onSave, onSubmit, onError, busy }: { roomId: string; userId: string; turnNumber: number; path: string; onSave: (blob: Blob) => Promise<boolean>; onSubmit: (path: string) => void; onError: (message: string) => void; busy: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const lastPoint = useRef<{ x: number; y: number } | null>(null)
  const history = useRef<ImageData[]>([])
  const redoHistory = useRef<ImageData[]>([])
  const [color, setColor] = useState('#b8a2ff')
  const [brush, setBrush] = useState(5)
  const [eraser, setEraser] = useState(false)
  const [savedPath, setSavedPath] = useState(path)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [busySave, setBusySave] = useState(false)
  const [modified, setModified] = useState(false)
  const saveTimer = useRef<number | null>(null)
  const isRestoring = useRef(false)
  const persistRef = useRef<() => Promise<void>>(async () => {})
  const draftPath = `${roomId}/${userId}/draft-${turnNumber}.png`

  useEffect(() => {
    if (!path || !supabase) return
    let active = true
    isRestoring.current = true
    void supabase.storage.from('story-drawings').createSignedUrl(path, 3600).then(({ data, error }) => {
      if (error) { onError(error.message); return }
      const image = new Image()
      image.onload = () => {
        const canvas = canvasRef.current
        const context = canvas?.getContext('2d')
        if (!active || !canvas || !context) return
        context.clearRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        isRestoring.current = false
      }
      image.src = data.signedUrl
    })
    return () => { active = false }
  }, [path, onError])
  useEffect(() => () => { if (saveTimer.current) window.clearTimeout(saveTimer.current) }, [])

  const snapshot = () => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (canvas && context) {
      history.current = [...history.current.slice(-19), context.getImageData(0, 0, canvas.width, canvas.height)]
      setUndoCount(history.current.length)
      redoHistory.current = []
      setRedoCount(0)
    }
  }
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - rect.left) * event.currentTarget.width / rect.width, y: (event.clientY - rect.top) * event.currentTarget.height / rect.height }
  }
  const pointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    snapshot(); drawing.current = true; lastPoint.current = point(event); setModified(true)
  }
  const pointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !lastPoint.current) return
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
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
    if (completedStroke) {
      if (saveTimer.current) { window.clearTimeout(saveTimer.current); saveTimer.current = null }
      void persistRef.current()
    }
  }
  const clear = () => { snapshot(); const canvas = canvasRef.current; const context = canvas?.getContext('2d'); if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height); setModified(true) }
  const undo = () => {
    const canvas = canvasRef.current; const context = canvas?.getContext('2d')
    const image = history.current.pop()
    if (canvas && context && image) {
      redoHistory.current.push(context.getImageData(0, 0, canvas.width, canvas.height))
      context.putImageData(image, 0, 0)
      setUndoCount(history.current.length); setRedoCount(redoHistory.current.length); setModified(true)
    }
  }
  const redo = () => {
    const canvas = canvasRef.current; const context = canvas?.getContext('2d')
    const image = redoHistory.current.pop()
    if (canvas && context && image) {
      history.current.push(context.getImageData(0, 0, canvas.width, canvas.height))
      context.putImageData(image, 0, 0)
      setUndoCount(history.current.length); setRedoCount(redoHistory.current.length); setModified(true)
    }
  }
  useEffect(() => {
    persistRef.current = async () => {
      const canvas = canvasRef.current
      if (!canvas) return
      setBusySave(true)
      canvas.toBlob((blob) => {
        if (!blob) { setBusySave(false); onError('Could not save your drawing. Please try again.'); return }
        void onSave(blob).then((saved) => {
          if (saved) { setSavedPath(draftPath); setModified(false) }
          setBusySave(false)
        }).catch((error: unknown) => {
          setBusySave(false)
          onError(error instanceof Error ? error.message : 'Could not save your drawing.')
        })
      }, 'image/png')
    }
  }, [draftPath, onError, onSave])
  useEffect(() => {
    if (!modified || isRestoring.current) return
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => { void persistRef.current() }, 1000)
    return () => { if (saveTimer.current) window.clearTimeout(saveTimer.current) }
  }, [modified, brush, color, eraser])
  const activeSavedPath = savedPath || path
  const submitDrawing = async () => {
    if (!modified && activeSavedPath) { onSubmit(activeSavedPath); return }
    const canvas = canvasRef.current
    if (!canvas) return
    if (saveTimer.current) { window.clearTimeout(saveTimer.current); saveTimer.current = null }
    setBusySave(true)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) { setBusySave(false); onError('Could not save your drawing. Please try again.'); return }
    try {
      const saved = await onSave(blob)
      setBusySave(false)
      if (saved) { setSavedPath(draftPath); setModified(false); onSubmit(draftPath) }
    } catch (error) {
      setBusySave(false)
      onError(error instanceof Error ? error.message : 'Could not save your drawing.')
    }
  }
  return <div className="drawing-editor">
    <div className="drawing-toolbar">
      <div className="tool-group">
        <button className={`draw-tool ${!eraser ? 'tool-selected' : ''}`} onClick={() => setEraser(false)} title="Brush"><span>✎</span></button>
        <button className={`draw-tool ${eraser ? 'tool-selected' : ''}`} onClick={() => setEraser(true)} title="Eraser"><span>◩</span></button>
        <button className="draw-tool" onClick={undo} disabled={undoCount === 0} title="Undo"><ArrowLeft size={15} /></button>
        <button className="draw-tool" onClick={redo} disabled={redoCount === 0} title="Redo"><ArrowRight size={15} /></button>
        <button className="draw-tool" onClick={() => setBrush(Math.min(24, brush + 3))} title="Increase brush size"><Plus size={15} /></button>
      </div>
      <div className="color-swatches">
        {['#b8a2ff', '#7aa9ff', '#ff9b80', '#ffc76b', '#70d4b0', '#f4f1ff'].map((value) => <button key={value} className={`color-swatch ${color === value ? 'swatch-selected' : ''}`} style={{ backgroundColor: value }} onClick={() => { setColor(value); setEraser(false) }} aria-label={`Brush color ${value}`} />)}
        <label className="custom-color" title="Choose any color"><input type="color" value={color} onChange={(e) => { setColor(e.target.value); setEraser(false) }} /></label>
      </div>
      <label className="brush-size"><span>SIZE</span><input type="range" min="2" max="25" value={brush} onChange={(e) => setBrush(Number(e.target.value))} /></label>
      <button className="draw-tool clear-tool" onClick={clear} title="Clear drawing"><Trash2 size={15} /></button>
    </div>
    <canvas ref={canvasRef} className="drawing-canvas" width={900} height={390} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} aria-label="Draw your story contribution" />
    <div className="editor-footer drawing-footer">
      <span>{busySave ? 'Saving your drawing…' : modified ? 'Saving your drawing…' : activeSavedPath ? 'Drawing draft saved privately.' : 'Your unfinished drawing is saved privately.'}</span>
      <button className="button button-primary" onClick={() => void submitDrawing()} disabled={busy || busySave || (!modified && !activeSavedPath)}>{busy ? 'Adding your drawing…' : 'Add your drawing'}<Send size={15} /></button>
    </div>
  </div>
}

function pageLabel(page: Page) { return ({ home: 'Home', stories: 'My stories', create: 'Create a story', join: 'Join a story', profile: 'Profile', settings: 'Settings' })[page] }

export default App
