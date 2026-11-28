export type ContributionMode = 'write' | 'draw' | 'both'
export type TurnMode = 'write' | 'draw'
export type StoryStatus = 'in_progress' | 'completed'
export type EventType = 'contribution' | 'drawing' | 'turn_skipped' | 'member_joined' | 'story_completed' | 'story_reopened'

export type LocalUser = {
  id: string
  username: string
  email: string
  passwordSalt: string
  passwordHash: string
  avatarUrl: string | null
  createdAt: string
}

export type LocalTurn = {
  id: string
  turnNumber: number
  userId: string
  mode: TurnMode
  status: 'active' | 'completed' | 'skipped'
  startedAt: string
  deadlineAt: string
}

export type LocalContribution = {
  id: string
  turnNumber: number
  userId: string
  kind: TurnMode
  body: string | null
  imageData: string | null
  createdAt: string
}

export type LocalMember = {
  userId: string
  turnPosition: number
  role: 'owner' | 'member'
  isActive: boolean
  joinedAt: string
}

export type LocalRoomEvent = {
  id: string
  eventType: EventType
  userId: string | null
  turnNumber: number | null
  createdAt: string
}

export type LocalRoom = {
  id: string
  title: string
  description: string | null
  inviteCode: string
  turnHours: number
  contributionMode: ContributionMode
  status: StoryStatus
  createdAt: string
  updatedAt: string
  members: LocalMember[]
  turns: LocalTurn[]
  contributions: LocalContribution[]
  events: LocalRoomEvent[]
}

export type LocalDraft = { kind: TurnMode; content: string; updatedAt: string }
export type LocalNotification = {
  id: string
  userId: string
  roomId: string
  turnNumber?: number | null
  message: string
  eventType: string
  createdAt: string
  read: boolean
}

export type LocalStore = {
  version: 1
  currentUserId: string | null
  users: LocalUser[]
  rooms: LocalRoom[]
  drafts: Record<string, LocalDraft>
  notifications: LocalNotification[]
}

export const STORAGE_KEY = 'fable.local.v1'
export const DRAWING_LIMIT = 1_800_000

export const createEmptyStore = (): LocalStore => ({
  version: 1,
  currentUserId: null,
  users: [],
  rooms: [],
  drafts: {},
  notifications: [],
})

export function readStore(): LocalStore {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (!raw) return createEmptyStore()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Fortune’s saved data could not be read. Export or clear this browser’s site data to start fresh.')
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as { version?: number }).version !== 1) {
    throw new Error('This browser contains an unsupported Fortune data version.')
  }
  return parsed as LocalStore
}

export function writeStore(store: LocalStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new Error('This browser is out of local storage space. Export your stories or remove older drawings to continue.')
    }
    throw error
  }
  window.dispatchEvent(new CustomEvent('fable-local-store-updated'))
}

export function makeId(): string {
  return crypto.randomUUID()
}

export function draftKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`
}

export function getActiveTurn(room: LocalRoom): LocalTurn | undefined {
  return room.turns.find((turn) => turn.status === 'active')
}

export function addNotification(store: LocalStore, userId: string, roomId: string, eventType: string, message: string, turnNumber: number | null = null): void {
  store.notifications.push({
    id: makeId(),
    userId,
    roomId,
    turnNumber,
    eventType,
    message,
    createdAt: new Date().toISOString(),
    read: false,
  })
}

function advanceTurn(store: LocalStore, room: LocalRoom, fromTurn: LocalTurn): void {
  if (room.status !== 'in_progress') return
  const activeMembers = room.members.filter((member) => member.isActive).sort((a, b) => a.turnPosition - b.turnPosition)
  if (!activeMembers.length) {
    room.status = 'completed'
    room.events.push({ id: makeId(), eventType: 'story_completed', userId: null, turnNumber: fromTurn.turnNumber, createdAt: new Date().toISOString() })
    return
  }

  const currentPosition = room.members.find((member) => member.userId === fromTurn.userId)?.turnPosition ?? 0
  const nextMember = activeMembers.find((member) => member.turnPosition > currentPosition) ?? activeMembers[0]
  const nextNumber = Math.max(...room.turns.map((turn) => turn.turnNumber)) + 1
  const mode: TurnMode = room.contributionMode === 'both'
    ? nextNumber % 2 === 0 ? 'draw' : 'write'
    : room.contributionMode
  const now = new Date()
  const turn: LocalTurn = {
    id: makeId(),
    turnNumber: nextNumber,
    userId: nextMember.userId,
    mode,
    status: 'active',
    startedAt: now.toISOString(),
    deadlineAt: new Date(now.getTime() + room.turnHours * 60 * 60 * 1000).toISOString(),
  }
  room.turns.push(turn)
  room.updatedAt = now.toISOString()
  addNotification(store, nextMember.userId, room.id, 'your_turn', `It’s your turn in “${room.title}”.`, turn.turnNumber)
}

export function skipTurn(store: LocalStore, room: LocalRoom, turn: LocalTurn, message?: string): void {
  turn.status = 'skipped'
  const now = new Date().toISOString()
  room.events.push({ id: makeId(), eventType: 'turn_skipped', userId: turn.userId, turnNumber: turn.turnNumber, createdAt: now })
  const username = store.users.find((user) => user.id === turn.userId)?.username ?? 'A storyteller'
  for (const member of room.members.filter((item) => item.isActive)) {
    addNotification(store, member.userId, room.id, 'turn_skipped', message ?? `${username}’s turn was skipped. The story has moved on.`, turn.turnNumber)
  }
  advanceTurn(store, room, turn)
}

export function expireDueTurns(store: LocalStore, now = Date.now()): boolean {
  let changed = false
  for (const room of store.rooms) {
    if (room.status !== 'in_progress') continue
    const turn = getActiveTurn(room)
    if (!turn || new Date(turn.deadlineAt).getTime() > now) continue
    skipTurn(store, room, turn)
    changed = true
  }
  return changed
}

export function notifyApproachingTurns(store: LocalStore, now = Date.now()): boolean {
  let changed = false
  for (const room of store.rooms) {
    if (room.status !== 'in_progress') continue
    const turn = getActiveTurn(room)
    if (!turn || !room.members.some((member) => member.userId === turn.userId && member.isActive)) continue
    const remaining = new Date(turn.deadlineAt).getTime() - now
    if (remaining <= 0 || remaining > 60 * 60 * 1000) continue
    const alreadyNotified = store.notifications.some((item) =>
      item.userId === turn.userId && item.roomId === room.id && item.eventType === 'turn_approaching' && item.turnNumber === turn.turnNumber,
    )
    if (!alreadyNotified) {
      addNotification(store, turn.userId, room.id, 'turn_approaching', `Your turn in “${room.title}” is approaching its deadline.`, turn.turnNumber)
      changed = true
    }
  }
  return changed
}

export function createStoryRoom(
  store: LocalStore,
  userId: string,
  input: { title: string; description: string; turnHours: number; mode: ContributionMode },
): LocalRoom {
  const title = input.title.trim()
  if (title.length < 1 || title.length > 64) throw new Error('Story titles must be 1–64 characters.')
  if (input.description.trim().length > 240) throw new Error('Descriptions can be up to 240 characters.')
  if (!Number.isInteger(input.turnHours) || input.turnHours < 1 || input.turnHours > 168) throw new Error('Turn length must be between 1 and 168 hours.')

  let inviteCode = ''
  do {
    inviteCode = crypto.randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()
  } while (store.rooms.some((room) => room.inviteCode === inviteCode))

  const id = makeId()
  const now = new Date()
  const firstMode: TurnMode = input.mode === 'draw' ? 'draw' : 'write'
  const room: LocalRoom = {
    id,
    title,
    description: input.description.trim() || null,
    inviteCode,
    turnHours: input.turnHours,
    contributionMode: input.mode,
    status: 'in_progress',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    members: [{ userId, turnPosition: 1, role: 'owner', isActive: true, joinedAt: now.toISOString() }],
    turns: [{
      id: makeId(), turnNumber: 1, userId, mode: firstMode, status: 'active',
      startedAt: now.toISOString(), deadlineAt: new Date(now.getTime() + input.turnHours * 60 * 60 * 1000).toISOString(),
    }],
    contributions: [],
    events: [],
  }
  store.rooms.push(room)
  addNotification(store, userId, room.id, 'your_turn', 'Your new story is ready. It’s your turn to begin.', 1)
  return room
}

export function joinStoryRoom(store: LocalStore, userId: string, inviteCode: string): LocalRoom {
  const room = store.rooms.find((item) => item.inviteCode === inviteCode.trim().toUpperCase())
  if (!room) throw new Error('That invite code wasn’t found. Double-check it and try again.')
  if (room.status === 'completed') throw new Error('This story is complete and no longer accepting storytellers.')
  const existing = room.members.find((member) => member.userId === userId)
  if (existing) { existing.isActive = true; return room }

  room.members.push({
    userId,
    turnPosition: Math.max(0, ...room.members.map((member) => member.turnPosition)) + 1,
    role: 'member',
    isActive: true,
    joinedAt: new Date().toISOString(),
  })
  const now = new Date().toISOString()
  room.events.push({ id: makeId(), eventType: 'member_joined', userId, turnNumber: null, createdAt: now })
  const username = store.users.find((user) => user.id === userId)?.username ?? 'A storyteller'
  for (const member of room.members.filter((item) => item.isActive && item.userId !== userId)) {
    addNotification(store, member.userId, room.id, 'member_joined', `${username} joined “${room.title}”.`)
  }
  return room
}

export function saveStoryDraft(store: LocalStore, room: LocalRoom, userId: string, kind: TurnMode, content: string): void {
  const turn = getActiveTurn(room)
  if (!turn || turn.userId !== userId || !room.members.some((member) => member.userId === userId && member.isActive)) {
    throw new Error('Only the current storyteller can save a draft.')
  }
  if (new Date(turn.deadlineAt).getTime() <= Date.now()) throw new Error('Your turn has expired. The story is moving to the next storyteller.')
  if (turn.mode !== kind) throw new Error(`This turn is for ${turn.mode === 'draw' ? 'drawing' : 'writing'}.`)
  if (kind === 'write' && content.length > 4000) throw new Error('Writing drafts must be under 4,000 characters.')
  if (kind === 'draw' && content.length > DRAWING_LIMIT) throw new Error('This drawing is too large to save in browser storage. Try a simpler drawing.')
  store.drafts[draftKey(room.id, userId)] = { kind, content, updatedAt: new Date().toISOString() }
}

export function submitContribution(
  store: LocalStore,
  room: LocalRoom,
  userId: string,
  kind: TurnMode,
  body: string,
  imageData: string | null,
): boolean {
  const turn = getActiveTurn(room)
  if (!turn || room.status !== 'in_progress') throw new Error('This story is not currently accepting contributions.')
  if (turn.userId !== userId) throw new Error('It isn’t your turn yet. Your draft will stay private until your turn starts.')
  if (new Date(turn.deadlineAt).getTime() <= Date.now()) {
    const username = store.users.find((user) => user.id === userId)?.username ?? 'A storyteller'
    skipTurn(store, room, turn, `${username}’s turn was skipped. The story has moved on.`)
    return false
  }
  if (turn.mode !== kind) throw new Error(`This turn is for ${turn.mode === 'draw' ? 'drawing' : 'writing'}.`)
  if (kind === 'write' && (!body.trim() || body.trim().length > 4000)) throw new Error('Add a paragraph between 1 and 4,000 characters.')
  if (kind === 'draw' && (!imageData || imageData.length > DRAWING_LIMIT)) throw new Error('Save a drawing under 1.8 MB before submitting it.')

  const now = new Date().toISOString()
  room.contributions.push({
    id: makeId(), turnNumber: turn.turnNumber, userId, kind,
    body: kind === 'write' ? body.trim() : null,
    imageData: kind === 'draw' ? imageData : null,
    createdAt: now,
  })
  turn.status = 'completed'
  delete store.drafts[draftKey(room.id, userId)]
  room.events.push({
    id: makeId(), eventType: kind === 'draw' ? 'drawing' : 'contribution',
    userId, turnNumber: turn.turnNumber, createdAt: now,
  })
  room.updatedAt = now
  const username = store.users.find((user) => user.id === userId)?.username ?? 'A storyteller'
  for (const member of room.members.filter((item) => item.isActive && item.userId !== userId)) {
    addNotification(store, member.userId, room.id, 'contribution', `${username} added to “${room.title}”.`, turn.turnNumber)
  }
  advanceTurn(store, room, turn)
  return true
}

export async function hashPassword(password: string, salt: string): Promise<string> {
  if (!crypto.subtle) throw new Error('Password hashing requires a secure browser context (HTTPS or localhost).')
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const saltBytes = Uint8Array.from(salt.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16))
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: 120_000, hash: 'SHA-256' }, key, 256)
  return Array.from(new Uint8Array(bits), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function makeSalt(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
