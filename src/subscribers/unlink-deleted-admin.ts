import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"

import { unlinkDeletedAdmin } from "../lib/haszno-login"

/** A deleted admin loses every way in, not only one of them. */
export default async function unlinkDeletedAdminHandler({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  await unlinkDeletedAdmin(container, event.data.id)
}

export const config: SubscriberConfig = { event: "user.deleted" }
