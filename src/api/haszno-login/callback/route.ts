import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  adminFor,
  adminPath,
  backToLogin,
  FLOW_COOKIE,
  hasznoLogin,
  readCookie,
  redeemCode,
  setFlowCookie,
  signIn,
  verifierFor,
} from "../../../lib/haszno-login"

/** GET /haszno-login/callback — Haszno sends the browser back here. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const config = hasznoLogin()
  if (!config) {
    return backToLogin(req, res, "off")
  }
  const verifier = verifierFor(readCookie(req, FLOW_COOKIE), req.query.state)
  if (!verifier) {
    return backToLogin(req, res, "failed")
  }
  setFlowCookie(res, "", 0)
  if (req.query.error) {
    // login_required answers a silent start: nobody asked, nothing to report.
    return backToLogin(
      req,
      res,
      req.query.error === "login_required" ? "" : req.query.error === "access_denied" ? "denied" : "failed"
    )
  }
  try {
    const member = typeof req.query.code === "string" ? await redeemCode(config, req.query.code, verifier) : null
    if (!member) {
      return backToLogin(req, res, "failed")
    }
    const admin = await adminFor(req.scope, member)
    if (!admin) {
      return backToLogin(req, res, "denied")
    }
    await signIn(req, admin)
    res.setHeader("Cache-Control", "no-store")
    res.redirect(303, adminPath(req.scope) || "/")
  } catch (error) {
    req.scope
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error(`Haszno sign-in failed: ${(error as Error).message}`)
    return backToLogin(req, res, "failed")
  }
}
