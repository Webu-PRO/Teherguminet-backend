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
  IAuthModuleService,
  IUserModuleService,
} from "@medusajs/framework/types"

export const SITE = "teherguminet"
const PROVIDER = "haszno"
const COOKIE_PATH = "/haszno-login"
export const FLOW_COOKIE = `${SITE}_haszno_flow`
/** Somebody removed from the Haszno team keeps access for at most this long. */
export const SESSION_MS = 8 * 60 * 60 * 1000

const VALUE = /^[A-Za-z0-9_-]{43}$/

export type HasznoMember = { id: number; email: string; name: string }
export type HasznoAdmin = { userId: string; authIdentityId: string }

/** What Medusa keeps in `session.auth_context`, plus the end of this sign-in. */
type AuthContext = { actor_id: string; haszno_until?: unknown }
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

/** Back to the login page; `result` tells it what to show. */
export function backToLogin(
  req: MedusaRequest,
  res: MedusaResponse,
  result: "denied" | "failed" | "off" | ""
) {
  res.setHeader("Cache-Control", "no-store")
  res.redirect(303, `${adminPath(req.scope)}/login${result ? `?haszno=${result}` : ""}`)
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
 * The admin user behind a Haszno member. The first visit links the admin with
 * the same e-mail, or creates one (without a password, so Haszno stays the only
 * way in). Null when that admin was deleted here: deleting must keep them out,
 * until the shop adds the same e-mail again.
 */
export async function adminFor(
  container: MedusaContainer,
  member: HasznoMember
): Promise<HasznoAdmin | null> {
  const auth = container.resolve<IAuthModuleService>(Modules.AUTH)
  const users = container.resolve<IUserModuleService>(Modules.USER)
  const entityId = String(member.id)

  const [identity] = await auth.listAuthIdentities({
    provider_identities: { entity_id: entityId, provider: PROVIDER },
  } as Parameters<IAuthModuleService["listAuthIdentities"]>[0])
  const linked = identity?.app_metadata?.user_id
  if (identity && typeof linked === "string") {
    const [user] = await users.listUsers({ id: linked })
    if (user) {
      return { userId: user.id, authIdentityId: identity.id }
    }
  }

  // Admins may be stored with capitals; there are only a handful of them.
  const sameEmail = (await users.listUsers({}, { take: 1000, withDeleted: true })).filter(
    (candidate) => candidate.email.toLowerCase() === member.email
  )
  let user = sameEmail.find((candidate) => !(candidate as { deleted_at?: unknown }).deleted_at)
  if (!user) {
    if (identity || sameEmail.length) {
      return null
    }
    // Hungarian order in Haszno: family name first. No role: the same full
    // admin an accepted invite gives.
    const [lastName = "", ...rest] = member.name.trim().split(/\s+/)
    user = await users.createUsers({
      email: member.email,
      first_name: rest.join(" ") || undefined,
      last_name: lastName || undefined,
    })
  }
  if (identity) {
    await auth.updateAuthIdentities({
      id: identity.id,
      app_metadata: { ...identity.app_metadata, user_id: user.id },
    })
    return { userId: user.id, authIdentityId: identity.id }
  }
  const created = await auth.createAuthIdentities({
    provider_identities: [{ provider: PROVIDER, entity_id: entityId }],
    app_metadata: { user_id: user.id },
  })
  return { userId: user.id, authIdentityId: created.id }
}

/**
 * A new session holding what Medusa's POST /auth/session would put there. The
 * end time lives inside the auth context, so a later password sign-in (which
 * replaces the context) is not cut short by it.
 */
export async function signIn(req: MedusaRequest, admin: HasznoAdmin) {
  const before = sessionOf(req)
  if (!before) {
    throw new Error("No session")
  }
  await regenerate(before)
  sessionOf(req)!.auth_context = {
    actor_id: admin.userId,
    actor_type: "user",
    auth_identity_id: admin.authIdentityId,
    app_metadata: { user_id: admin.userId },
    user_metadata: {},
    haszno_until: Date.now() + SESSION_MS,
  } as AuthContext
}

/**
 * Middleware of /admin/* and /auth/*: a Haszno session ends at its end time,
 * however active it is, and at once when its admin is deleted or the feature is
 * switched off.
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
    if (hasznoLogin() && Date.now() < Number(context.haszno_until)) {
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
 * refresh, MFA): the token would outlive the Haszno sign-in.
 */
export function refuseHasznoRenewal(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (sessionOf(req)?.auth_context?.haszno_until !== undefined) {
    return res.status(401).json({ message: "Lépjen be újra a Haszno-fiókjával." })
  }
  next()
}

/**
 * Medusa unlinks only one sign-in method of a deleted admin. With a password
 * and a Haszno identity the other one would still open the admin. An identity
 * that is also a customer login stays, without the admin; the rest are removed,
 * so the shop can invite the same person again.
 */
export async function unlinkDeletedAdmin(container: MedusaContainer, userId: string) {
  const auth = container.resolve<IAuthModuleService>(Modules.AUTH)
  const identities = await auth.listAuthIdentities({
    app_metadata: { user_id: userId },
  } as Parameters<IAuthModuleService["listAuthIdentities"]>[0])
  for (const identity of identities) {
    const shared = Object.entries(identity.app_metadata ?? {}).some(
      ([key, value]) => key !== "user_id" && value !== null
    )
    if (shared) {
      await auth.updateAuthIdentities({
        id: identity.id,
        app_metadata: { ...identity.app_metadata, user_id: null },
      })
    } else {
      await auth.deleteAuthIdentities([identity.id])
    }
  }
}
