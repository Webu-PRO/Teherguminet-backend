import { createHash } from "crypto"
import {
  adminFor,
  backToLogin,
  endHasznoSession,
  hasznoLogin,
  landingPage,
  protectHasznoLink,
  redeemCode,
  refuseHasznoRenewal,
  SESSION_MS,
  signIn,
  startFlow,
  stillAllowed,
  verifierFor,
  wantsApp,
} from "../haszno-login"

const SECRET = "s".repeat(40)
const config = { secret: SECRET, origin: "https://haszno.test" }
const member = { id: 7, email: "a@b.hu", name: "Teszt Éva" }

/** The part of the user module the sign-in uses. */
function store() {
  const users: any[] = []
  const service = {
    listUsers: async (f: any, c?: any) =>
      users.filter((u) => (!f.id || u.id === f.id) && (c?.withDeleted || !u.deleted_at)),
    createUsers: async (d: any) => {
      users.push({ id: `user_${users.length + 1}`, ...d })
      return users[users.length - 1]
    },
    updateUsers: async ({ id, ...d }: any) => {
      Object.assign(users.find((u) => u.id === id), d)
    },
  }
  return { users, container: { resolve: () => service } as any }
}

function session(context?: Record<string, unknown>) {
  const req: any = { headers: {} }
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

  it("creates once, follows a changed e-mail and keeps a deleted admin out", async () => {
    const { users, container } = store()
    expect(await adminFor(container, member)).toBe("user_1")
    expect(users[0]).toMatchObject({ last_name: "Teszt", first_name: "Éva", metadata: { haszno_id: 7 } })
    const moved = { ...member, email: "new@b.hu" }
    expect(await adminFor(container, moved)).toBe("user_1")
    users[0].deleted_at = new Date()
    expect(await adminFor(container, member)).toBeNull()
    expect(await adminFor(container, moved)).toBeNull()
    expect(users).toHaveLength(1)
    // The shop added the same person again.
    users.push({ id: "user_2", email: "A@b.hu", metadata: { role: "orders" } })
    expect(await adminFor(container, member)).toBe("user_2")
    expect(users[1].metadata).toEqual({ role: "orders", haszno_id: 7 })
  })

  it("never creates a deleted admin on a first Haszno visit", async () => {
    const { users, container } = store()
    users.push({ id: "user_1", email: "a@b.hu", deleted_at: new Date() })
    expect(await adminFor(container, member)).toBeNull()
    expect(users).toHaveLength(1)
  })

  it("lets no admin write the Haszno link", () => {
    const run = (metadata: Record<string, unknown> | null) => {
      const req: any = { body: { metadata }, validatedBody: { metadata: metadata && { ...metadata } } }
      const next = jest.fn()
      protectHasznoLink(req, response(), next)
      expect(next).toHaveBeenCalledTimes(1)
      return [req.body.metadata, req.validatedBody.metadata]
    }
    expect(run({ role: "orders", haszno_id: 9 })).toEqual([{ role: "orders" }, { role: "orders" }])
    expect(run({ haszno_id: "" })).toEqual([{}, {}])
    expect(run(null)).toEqual([undefined, undefined])
  })

  it("signs in on a new session that ends after 8 hours", async () => {
    const { users, container } = store()
    users.push({ id: "user_1", email: "a@b.hu" })
    const req = session({ actor_id: "planted" })
    const planted = req.session
    req.scope = container
    jest.spyOn(Date, "now").mockReturnValue(1_000)
    await signIn(req, "user_1", 7)
    expect(req.session).not.toBe(planted)
    expect(req.session.auth_context).toMatchObject({
      actor_id: "user_1",
      actor_type: "user",
      auth_identity_id: "",
      haszno_until: 1_000 + SESSION_MS,
      haszno_id: 7,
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

  it("ends within minutes once Haszno says no, and survives a short outage only", async () => {
    let now = 1_000_000
    let answer: () => Promise<any> = async () => ({ ok: true, json: async () => ({ allowed: true }) })
    jest.spyOn(Date, "now").mockImplementation(() => now)
    const ask = jest.spyOn(global, "fetch").mockImplementation((() => answer()) as any)
    const at = (minutes: number, id = 501) => {
      now = 1_000_000 + minutes * 60_000
      return stillAllowed(config, id, 1_000_000)
    }
    expect(await at(1)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(await Promise.all([at(3), at(3)])).toEqual([true, true])
    expect(ask).toHaveBeenCalledTimes(1)
    expect(String(ask.mock.calls[0][0])).toBe("https://haszno.test/api/auth/store-login/teherguminet/check")
    answer = async () => ({ ok: true, json: async () => ({ allowed: false }) })
    expect(await at(6)).toBe(false)

    answer = async () => Promise.reject(new Error("down"))
    expect(await at(60, 502)).toBe(true)
    expect(await at(74, 502)).toBe(true)
    expect(await at(76, 502)).toBe(false)
  })

  it("ends the session of a deleted admin", async () => {
    const req = session({ actor_id: "gone", haszno_until: Date.now() + SESSION_MS, haszno_id: 7 })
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

  it("lets a request with its own bearer token through", () => {
    const req = session({ actor_id: "u", haszno_until: 1 })
    req.headers.authorization = "Bearer token"
    const next = jest.fn()
    refuseHasznoRenewal(req, response(), next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  const returns = (to: unknown) => {
    const scope = { resolve: () => ({ admin: { path: "/app" } }) } as any
    const back = (result: "denied" | "") => {
      const res = { setHeader: jest.fn(), redirect: jest.fn() }
      backToLogin({ scope } as any, res as any, result, wantsApp(to))
      return res.redirect.mock.calls[0][1]
    }
    return [landingPage(scope, wantsApp(to)), back(""), back("denied")]
  }

  it("returns to the Medusa admin, whatever is asked for", () => {
    const app = ["/app", "/app/login", "/app/login?haszno=denied"]
    expect(returns(undefined)).toEqual(app)
    expect(returns("https://evil.test")).toEqual(app)
  })
})
