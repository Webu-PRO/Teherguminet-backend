import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import {
  backToLogin,
  hasznoAnswers,
  hasznoLogin,
  setFlowCookie,
  startFlow,
} from "../../lib/haszno-login"

/** GET /haszno-login — starts the Haszno sign-in; ?silent=1 never shows a sign-in page. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const silent = req.query.silent === "1"
  const config = hasznoLogin()
  if (!config) {
    return backToLogin(req, res, silent ? "" : "off")
  }
  const flow = startFlow(config.origin, silent)
  if (silent && !(await hasznoAnswers(flow.location))) {
    return backToLogin(req, res, "")
  }
  setFlowCookie(res, flow.cookie, 15 * 60)
  res.setHeader("Cache-Control", "no-store")
  res.redirect(303, flow.location)
}
