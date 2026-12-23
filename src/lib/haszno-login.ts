/**
 * "Belépés Haszno-fiókkal" for the Medusa admin. Haszno decides who may enter
 * (see the store login in haszno-labs/haszno); this side turns that answer into
 * the cookie session the admin dashboard uses.
 *
 *   GET /haszno-login           starts: state + PKCE verifier go into a cookie
 *   GET /haszno-login/callback  redeems the one-time code server to server
 *   GET /haszno-login/status    tells the login page whether to offer it
 *
 * Off until HASZNO_LOGIN_SECRET is set.
 */
import { createHash, randomBytes, timingSafeEqual } from "crypto"
import type { MedusaContainer } from "@medusajs/framework"
import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type {
  ConfigModule,
  IUserModuleService,
} from "@medusajs/framework/types"

export const SITE = "teherguminet"
/** The shop's own panel, where a sign-in lands unless it asked for the Medusa admin; "" = none. */
const PANEL: string = ""
const COOKIE_PATH = "/haszno-login"
export const FLOW_COOKIE = `${SITE}_haszno_flow`
/** A sign-in ends after this long at most; a removal in Haszno ends it within minutes (stillAllowed). */
export const SESSION_MS = 8 * 60 * 60 * 1000

const VALUE = /^[A-Za-z0-9_-]{43}$/

export type HasznoMember = { id: number; email: string; name: string }

/** What Medusa keeps in `session.auth_context`, plus the end of this sign-in. */
type AuthContext = { actor_id: string; haszno_until?: unknown; haszno_id?: unknown }
type Session = {
  auth_context?: AuthContext
  regenerate(done: (error?: unknown) => void): void
}

const sessionOf = (req: MedusaRequest) => (req as unknown as { session?: Session }).session

const regenerate = (session: Session) =>
  new Promise<void>((resolve, reject) =>
    session.regenerate((error) => (error ? reject(error) : resolve()))
  )

export const hasznoLogin = () => {
  const secret = process.env.HASZNO_LOGIN_SECRET?.trim() ?? ""
  const origin = (process.env.HASZNO_LOGIN_ORIGIN?.trim() || "https://haszno.com").replace(/\/$/, "")
  return secret.length >= 32 ? { secret, origin } : null
}

const random = () => randomBytes(32).toString("base64url")
const s256 = (value: string) => createHash("sha256").update(value).digest("base64url")

export function readCookie(req: MedusaRequest, name: string): string {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=")
    if (at > 0 && part.slice(0, at).trim() === name) {
      return part.slice(at + 1).trim()
    }
  }
  return ""
}

export function setFlowCookie(res: MedusaResponse, value: string, seconds: number) {
  res.cookie(FLOW_COOKIE, value, {
    path: COOKIE_PATH,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: seconds * 1000,
  })
}

/** The admin dashboard's address on this backend ("/app" unless ADMIN_PATH moves it). */
export function adminPath(container: MedusaContainer): string {
  const config = container.resolve<ConfigModule>(ContainerRegistrationKeys.CONFIG_MODULE)
  return (config.admin?.path ?? "/app").replace(/\/+$/, "")
}

/** Only the Medusa admin can be asked for; where there is a panel, every other sign-in ends there. */
export const wantsApp = (to: unknown) => !PANEL || to === "app"

export function landingPage(container: MedusaContainer, toApp: boolean): string {
  return toApp ? adminPath(container) || "/" : PANEL
}

/** Back to the login page; `result` tells it what to show. */
export function backToLogin(
  req: MedusaRequest,
  res: MedusaResponse,
  result: "denied" | "failed" | "off" | "",
  toApp: boolean
) {
  const page = toApp ? `${adminPath(req.scope)}/login` : PANEL
  res.setHeader("Cache-Control", "no-store")
  res.redirect(303, `${page}${result ? `?haszno=${result}` : ""}`)
}

export function startFlow(origin: string, silent: boolean) {
  const state = random()
  const verifier = random()
  const query = new URLSearchParams({ challenge: s256(verifier), state })
  if (silent) {
    query.set("silent", "1")
  }
  return {
    cookie: `${state}.${verifier}`,
    location: `${origin}/api/auth/store-login/${SITE}/authorize?${query}`,
  }
}

/** The verifier of the flow this browser started, or null when `state` is not its own. */
export function verifierFor(cookie: string, state: unknown): string | null {
  const [expected = "", verifier = ""] = cookie.split(".")
  if (typeof state !== "string" || !VALUE.test(expected) || !VALUE.test(verifier) || !VALUE.test(state)) {
    return null
  }
  return timingSafeEqual(Buffer.from(expected), Buffer.from(state)) ? verifier : null
}

/** Is Haszno answering this sign-in? A silent start must fall back to the form when it is not. */
export async function hasznoAnswers(location: string): Promise<boolean> {
  try {
    const res = await fetch(location, { redirect: "manual", signal: AbortSignal.timeout(3_000) })
    return res.status === 303
  } catch {
    return false
  }
}

export async function redeemCode(
  config: { secret: string; origin: string },
  code: string,
  verifier: string
): Promise<HasznoMember | null> {
  const res = await fetch(`${config.origin}/api/auth/store-login/${SITE}/exchange`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.secret}`,
    },
    body: JSON.stringify({ code, verifier }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    return null
  }
  const member = (await res.json()) as Partial<HasznoMember> | null
  return member &&
    Number.isSafeInteger(member.id) &&
    typeof member.email === "string" &&
    member.email.includes("@")
    ? { id: member.id as number, email: member.email.trim().toLowerCase(), name: String(member.name ?? "") }
    : null
}

/**
 * The admin user behind a Haszno member; the link is `metadata.haszno_id` on the
 * user. The first visit links the admin with the same e-mail, or creates one
 * (without a password, so Haszno stays the only way in). No second auth identity,
 * so deleting an admin in Medusa removes their password access by itself. Null
 * when that admin was deleted here: deleting must keep them out, even after a
 * changed Haszno e-mail, until the shop adds them again.
 */
export async function adminFor(container: MedusaContainer, member: HasznoMember): Promise<string | null> {
  const users = container.resolve<IUserModuleService>(Modules.USER)
  // Soft-deleted rows keep their metadata. There are only a handful of admins.
  const all = await users.listUsers({}, { take: 1000, withDeleted: true })
  const isDeleted = (user: object) => Boolean((user as { deleted_at?: unknown }).deleted_at)
  const isMember = (user: (typeof all)[number]) => user.metadata?.haszno_id === member.id
  // Admins may be stored with capitals.
  const hasEmail = (user: (typeof all)[number]) => user.email.toLowerCase() === member.email
  const live = all.filter((user) => !isDeleted(user))

  const linked = live.find(isMember)
  if (linked) {
    return linked.id
  }
  const sameEmail = live.find(hasEmail)
  if (sameEmail) {
    await users.updateUsers({ id: sameEmail.id, metadata: { ...sameEmail.metadata, haszno_id: member.id } })
    return sameEmail.id
  }
  if (all.some((user) => isDeleted(user) && (isMember(user) || hasEmail(user)))) {
    return null
  }
  // Hungarian order in Haszno: family name first. No role: the same full
  // admin an accepted invite gives.
  const [lastName = "", ...rest] = member.name.trim().split(/\s+/)
  const created = await users.createUsers({
    email: member.email,
    first_name: rest.join(" ") || undefined,
    last_name: lastName || undefined,
    metadata: { haszno_id: member.id },
  })
  return created.id
}

/**
 * A new session holding what Medusa's POST /auth/session would put there, with
 * no auth identity behind it (the empty id matches none, as for an API key, so
 * no token and no MFA factor can be made from this session). The
 * end time lives inside the auth context, so a later password sign-in (which
 * replaces the context) is not cut short by it.
 */
export async function signIn(req: MedusaRequest, userId: string, hasznoId: number) {
  const before = sessionOf(req)
  if (!before) {
    throw new Error("No session")
  }
  await regenerate(before)
  sessionOf(req)!.auth_context = {
    actor_id: userId,
    actor_type: "user",
    auth_identity_id: "",
    app_metadata: { user_id: userId },
    user_metadata: {},
    haszno_until: Date.now() + SESSION_MS,
    haszno_id: hasznoId,
  } as AuthContext
}

/** How long an answer of Haszno counts, and how long a session outlives a silent Haszno. */
const CHECK_MS = 2 * 60 * 1000
const GRACE_MS = 15 * 60 * 1000
const RETRY_MS = 20 * 1000

type Check = {
  allowed: boolean
  confirmedAt: number
  askAgainAt: number
  /** The first of the unanswered questions since the last answer. */
  silentSince?: number
  asking?: Promise<void>
}
const checks = new Map<number, Check>()

async function askHaszno(config: { secret: string; origin: string }, id: number, check: Check) {
  try {
    const res = await fetch(`${config.origin}/api/auth/store-login/${SITE}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.secret}` },
      body: JSON.stringify({ id }),
      redirect: "error",
      signal: AbortSignal.timeout(4_000),
    })
    const answer = res.ok ? ((await res.json()) as { allowed?: unknown } | null) : null
    if (typeof answer?.allowed === "boolean") {
      check.allowed = answer.allowed
      check.confirmedAt = Date.now()
      check.silentSince = undefined
      check.askAgainAt = Date.now() + CHECK_MS
      return
    }
  } catch {
    // No answer: the last one counts for a while, see stillAllowed.
  }
  check.silentSince ??= Date.now()
  check.askAgainAt = Date.now() + RETRY_MS
}

/**
 * May this Haszno member still be here? Somebody removed there is out within
 * CHECK_MS. While Haszno gives no answer, its last yes (at first the sign-in
 * itself) counts for GRACE_MS more, then the session ends. One failed question
 * after a long break signs nobody out.
 */
export async function stillAllowed(
  config: { secret: string; origin: string },
  id: number,
  signedInAt: number
): Promise<boolean> {
  let check = checks.get(id)
  if (!check || signedInAt > check.confirmedAt) {
    // A sign-in is an answer of Haszno too, newer than what is remembered.
    check = { allowed: true, confirmedAt: signedInAt, askAgainAt: signedInAt + CHECK_MS }
    checks.set(id, check)
  }
  if (Date.now() >= check.askAgainAt) {
    const current = check
    current.asking ??= askHaszno(config, id, current).finally(() => {
      current.asking = undefined
    })
    await current.asking
  }
  return check.allowed && (check.silentSince === undefined || Date.now() - check.silentSince < GRACE_MS)
}

/**
 * Middleware of /admin/* and /auth/*: a Haszno session ends at its end time,
 * however active it is, within minutes when Haszno no longer allows the person,
 * and at once when its admin is deleted or the feature is switched off.
 */
export async function endHasznoSession(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const session = sessionOf(req)
  const context = session?.auth_context
  if (!session || context?.haszno_until === undefined) {
    return next()
  }
  try {
    const config = hasznoLogin()
    const until = Number(context.haszno_until)
    if (
      config &&
      Date.now() < until &&
      typeof context.haszno_id === "number" &&
      (await stillAllowed(config, context.haszno_id, until - SESSION_MS))
    ) {
      const users = req.scope.resolve<IUserModuleService>(Modules.USER)
      const [user] = await users.listUsers({ id: context.actor_id })
      if (user) {
        return next()
      }
    }
    // Medusa may have read the session already: then this request is refused here.
    const signedInByIt = (req as unknown as { auth_context?: unknown }).auth_context === context
    await regenerate(session)
    if (signedInByIt) {
      return res.status(401).json({ message: "Lépjen be újra a Haszno-fiókjával." })
    }
    next()
  } catch (error) {
    next(error)
  }
}

/**
 * Middleware of the routes that would trade a session for a token (token
 * refresh, MFA): the token would outlive the Haszno sign-in. A request with its
 * own bearer token goes on: even where Medusa reads the session first, there is
 * no auth identity behind it to make a token from.
 */
export function refuseHasznoRenewal(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const bearer = /^bearer\s+\S/i.test(req.headers.authorization ?? "")
  if (!bearer && sessionOf(req)?.auth_context?.haszno_until !== undefined) {
    return res.status(401).json({ message: "Lépjen be újra a Haszno-fiókjával." })
  }
  next()
}

/**
 * Middleware of POST /admin/users/:id: only the sign-in writes metadata.haszno_id.
 * An admin who could set it would send a Haszno account into another user, or
 * remove the mark that keeps a deleted admin out. Medusa merges metadata, so
 * leaving the key out keeps the stored value.
 */
export function protectHasznoLink(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  for (const body of [req.body, (req as { validatedBody?: unknown }).validatedBody]) {
    if (body && typeof body === "object" && "metadata" in body) {
      const { metadata } = body as { metadata?: unknown }
      if (metadata && typeof metadata === "object") {
        delete (metadata as Record<string, unknown>).haszno_id
      } else {
        // null would clear everything, the link with it.
        delete (body as { metadata?: unknown }).metadata
      }
    }
  }
  next()
}
