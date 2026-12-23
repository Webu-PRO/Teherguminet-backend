import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import {
  backToLogin,
  hasznoAnswers,
  hasznoLogin,
  setFlowCookie,
  startFlow,
  wantsApp,
} from "../../lib/haszno-login"

/**
 * GET /haszno-login — starts the Haszno sign-in; ?silent=1 never shows a sign-in
 * page, ?to=app ends in the Medusa admin where the shop has its own panel too.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const silent = req.query.silent === "1"
  const toApp = wantsApp(req.query.to)
  const config = hasznoLogin()
  if (!config) {
    return backToLogin(req, res, silent ? "" : "off", toApp)
  }
  const flow = startFlow(config.origin, silent)
  if (silent && !(await hasznoAnswers(flow.location))) {
    return backToLogin(req, res, "", toApp)
  }
  setFlowCookie(res, toApp ? `${flow.cookie}.app` : flow.cookie, 15 * 60)
  res.setHeader("Cache-Control", "no-store")
  res.redirect(303, flow.location)
}
