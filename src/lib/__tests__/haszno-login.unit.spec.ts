import { createHash } from "crypto"
import {
  adminFor,
  endHasznoSession,
  hasznoLogin,
  redeemCode,
  refuseHasznoRenewal,
  SESSION_MS,
  signIn,
  startFlow,
  unlinkDeletedAdmin,
  verifierFor,
} from "../haszno-login"

const SECRET = "s".repeat(40)
const config = { secret: SECRET, origin: "https://haszno.test" }
const member = { id: 7, email: "a@b.hu", name: "Teszt Éva" }

/** The parts of the user and auth modules the sign-in uses. */
function store() {
  const users: any[] = []
  const identities: any[] = []
  const services: Record<string, unknown> = {
    auth: {
      listAuthIdentities: async (f: any) =>
        identities.filter((i) =>
          f.app_metadata
            ? i.app_metadata.user_id === f.app_metadata.user_id
            : i.entity === f.provider_identities.entity_id
        ),
      createAuthIdentities: async (d: any) => {
        const row = {
          id: `auth_${identities.length + 1}`,
          entity: d.provider_identities[0].entity_id,
          app_metadata: d.app_metadata,
        }
        identities.push(row)
        return row
      },
      updateAuthIdentities: async (d: any) => {
        Object.assign(identities.find((i) => i.id === d.id), d)
      },
      deleteAuthIdentities: async (ids: string[]) => {
        identities.splice(0, identities.length, ...identities.filter((i) => !ids.includes(i.id)))
      },
    },
    user: {
      listUsers: async (f: any, c?: any) =>
        users.filter((u) => (!f.id || u.id === f.id) && (c?.withDeleted || !u.deleted_at)),
      createUsers: async (d: any) => {
        users.push({ id: `user_${users.length + 1}`, ...d })
        return users[users.length - 1]
      },
    },
  }
  return { users, identities, container: { resolve: (key: string) => services[key] } as any }
}

function session(context?: Record<string, unknown>) {
  const req: any = {}
  const make = (auth_context?: Record<string, unknown>) => ({
    auth_context,
    regenerate(done: () => void) {
      req.session = make()
      done()
    },
  })
  req.session = make(context)
  return req
}

const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() }) as any

describe("haszno-login", () => {
  beforeEach(() => {
    process.env.HASZNO_LOGIN_SECRET = SECRET
    delete process.env.HASZNO_LOGIN_ORIGIN
  })
  afterEach(() => {
    delete process.env.HASZNO_LOGIN_SECRET
    jest.restoreAllMocks()
  })

  it("is off without a long secret", () => {
    delete process.env.HASZNO_LOGIN_SECRET
    expect(hasznoLogin()).toBeNull()
    process.env.HASZNO_LOGIN_SECRET = "short"
    expect(hasznoLogin()).toBeNull()
    process.env.HASZNO_LOGIN_SECRET = SECRET
    expect(hasznoLogin()).toEqual({ secret: SECRET, origin: "https://haszno.com" })
  })

  it("gives the verifier only to the browser that started the flow", () => {
    const flow = startFlow(config.origin, true)
    const url = new URL(flow.location)
    const state = url.searchParams.get("state")
    const verifier = verifierFor(flow.cookie, state)
    expect(url.pathname).toMatch(/^\/api\/auth\/store-login\/[a-z]+\/authorize$/)
    expect(createHash("sha256").update(verifier!).digest("base64url")).toBe(url.searchParams.get("challenge"))
    expect(url.searchParams.get("silent")).toBe("1")
    expect(verifierFor(flow.cookie, "x".repeat(43))).toBeNull()
    expect(verifierFor(flow.cookie, [state])).toBeNull()
    expect(verifierFor("", state)).toBeNull()
  })

  it("accepts only a complete answer from Haszno", async () => {
    const answer = (status: number, body: unknown) =>
      jest.spyOn(global, "fetch").mockResolvedValueOnce(new Response(JSON.stringify(body), { status }))
    answer(200, { id: 7, email: " A@B.hu ", name: "Teszt Éva" })
    expect(await redeemCode(config, "c", "v")).toEqual(member)
    answer(410, member)
    expect(await redeemCode(config, "c", "v")).toBeNull()
    answer(200, null)
    expect(await redeemCode(config, "c", "v")).toBeNull()
  })

  it("creates once, keeps a deleted admin out and lets a re-added one back", async () => {
    const { users, container } = store()
    const first = await adminFor(container, member)
    expect(first).toEqual({ userId: "user_1", authIdentityId: "auth_1" })
    expect(users[0]).toMatchObject({ last_name: "Teszt", first_name: "Éva" })
    expect(await adminFor(container, member)).toEqual(first)
    users[0].deleted_at = new Date()
    expect(await adminFor(container, member)).toBeNull()
    users.push({ id: "user_2", email: "A@b.hu" })
    expect(await adminFor(container, member)).toEqual({ userId: "user_2", authIdentityId: "auth_1" })
  })

  it("never creates a deleted admin on a first Haszno visit", async () => {
    const { users, container } = store()
    users.push({ id: "user_1", email: "a@b.hu", deleted_at: new Date() })
    expect(await adminFor(container, member)).toBeNull()
    expect(users).toHaveLength(1)
  })

  it("removes a deleted admin's identities, but keeps a customer login", async () => {
    const { identities, container } = store()
    identities.push(
      { id: "a", app_metadata: { user_id: "user_1" } },
      { id: "b", app_metadata: { user_id: "user_1", customer_id: "cus_1" } }
    )
    await unlinkDeletedAdmin(container, "user_1")
    expect(identities).toEqual([{ id: "b", app_metadata: { user_id: null, customer_id: "cus_1" } }])
  })

  it("signs in on a new session that ends after 8 hours", async () => {
    const { users, container } = store()
    users.push({ id: "user_1", email: "a@b.hu" })
    const req = session({ actor_id: "planted" })
    const planted = req.session
    req.scope = container
    jest.spyOn(Date, "now").mockReturnValue(1_000)
    await signIn(req, { userId: "user_1", authIdentityId: "auth_1" })
    expect(req.session).not.toBe(planted)
    expect(req.session.auth_context).toMatchObject({
      actor_id: "user_1",
      actor_type: "user",
      auth_identity_id: "auth_1",
      haszno_until: 1_000 + SESSION_MS,
    })

    const next = jest.fn()
    req.auth_context = req.session.auth_context
    await endHasznoSession(req, response(), next)
    expect(next).toHaveBeenCalledTimes(1)

    jest.spyOn(Date, "now").mockReturnValue(1_000 + SESSION_MS)
    const res = response()
    await endHasznoSession(req, res, next)
    expect(res.status).toHaveBeenCalledWith(401)
    expect(req.session.auth_context).toBeUndefined()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("ends the session of a deleted admin", async () => {
    const req = session({ actor_id: "gone", haszno_until: Date.now() + 60_000 })
    req.scope = store().container
    req.auth_context = req.session.auth_context
    const res = response()
    await endHasznoSession(req, res, jest.fn())
    expect(res.status).toHaveBeenCalledWith(401)
  })

  it("gives no token for a Haszno session, and leaves password sessions alone", async () => {
    const run = (context: Record<string, unknown>) => {
      const next = jest.fn()
      const res = response()
      refuseHasznoRenewal(session(context), res, next)
      return { status: res.status.mock.calls[0]?.[0], passed: next.mock.calls.length }
    }
    expect(run({ actor_id: "u", haszno_until: 1 })).toEqual({ status: 401, passed: 0 })
    expect(run({ actor_id: "u" })).toEqual({ status: undefined, passed: 1 })
  })
})
