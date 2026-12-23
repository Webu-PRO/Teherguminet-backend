import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  adminFor,
  backToLogin,
  FLOW_COOKIE,
  hasznoLogin,
  landingPage,
  readCookie,
  redeemCode,
  setFlowCookie,
  signIn,
  verifierFor,
  wantsApp,
} from "../../../lib/haszno-login"

/** GET /haszno-login/callback — Haszno sends the browser back here. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const cookie = readCookie(req, FLOW_COOKIE)
  const toApp = wantsApp(cookie.split(".")[2])
  const config = hasznoLogin()
  if (!config) {
    return backToLogin(req, res, "off", toApp)
  }
  const verifier = verifierFor(cookie, req.query.state)
  if (!verifier) {
    return backToLogin(req, res, "failed", toApp)
  }
  setFlowCookie(res, "", 0)
  if (req.query.error) {
    // login_required answers a silent start: nobody asked, nothing to report.
    return backToLogin(
      req,
      res,
      req.query.error === "login_required" ? "" : req.query.error === "access_denied" ? "denied" : "failed",
      toApp
    )
  }
  try {
    const member = typeof req.query.code === "string" ? await redeemCode(config, req.query.code, verifier) : null
    if (!member) {
      return backToLogin(req, res, "failed", toApp)
    }
    const userId = await adminFor(req.scope, member)
    if (!userId) {
      return backToLogin(req, res, "denied", toApp)
    }
    await signIn(req, userId, member.id)
    res.setHeader("Cache-Control", "no-store")
    res.redirect(303, landingPage(req.scope, toApp))
  } catch (error) {
    req.scope
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(`Haszno sign-in failed: ${(error as Error).message}`)
    return backToLogin(req, res, "failed", toApp)
  }
}
