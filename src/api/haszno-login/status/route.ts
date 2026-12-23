import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { hasznoLogin } from "../../../lib/haszno-login"

/** GET /haszno-login/status — public: does the login page offer the Haszno button? */
export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  res.json({ enabled: hasznoLogin() !== null })
}
