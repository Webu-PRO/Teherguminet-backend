import type { MedusaContainer } from "@medusajs/framework/types"

import { resolveTomketConfig } from "../lib/tomket"
import { runTomketDotSync } from "../lib/tomket-import"
import {
  isTomketRunActive,
  readTomketStatus,
  releaseTomketRun,
  tryAcquireTomketRun,
} from "../lib/tomket-status"

/** Keeps the production date (DOT) shown on the product pages current. */
export default async function syncTomketDotJob(container: MedusaContainer) {
  const logger = container.resolve("logger")

  // An import writes the same variants; the next hour catches up.
  if (resolveTomketConfig().missing.length || !tryAcquireTomketRun("stock-sync")) {
    return
  }

  try {
    if (isTomketRunActive(await readTomketStatus(container))) {
      return
    }
    const { checked, updated } = await runTomketDotSync(container)
    logger.info(
      `[tomket] Gyártási idő: ${updated}/${checked} gumi adata változott.`
    )
  } catch (error) {
    logger.error(
      `[tomket] Gyártási idő frissítés hiba: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
  } finally {
    releaseTomketRun()
  }
}

// Between two stock syncs (every 15 minutes), never at the same minute.
export const config = {
  name: "sync-tomket-dot",
  schedule: process.env.TOMKET_DOT_SYNC_CRON || "7 * * * *",
}
