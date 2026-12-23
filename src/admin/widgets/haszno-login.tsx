import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { Button, Text } from "@medusajs/ui"
import { useEffect, useState } from "react"

const MESSAGES = new Map([
  ["denied", "Ezzel a Haszno-fiókkal nem lehet belépni ide."],
  ["failed", "A Haszno-belépés nem sikerült. Próbálja újra."],
  ["off", "A Haszno-belépés most nem érhető el."],
])

/** "Belépés Haszno-fiókkal" under the login form (src/lib/haszno-login.ts). */
const HasznoLoginWidget = () => {
  const [enabled, setEnabled] = useState(false)
  const message = MESSAGES.get(new URLSearchParams(window.location.search).get("haszno") ?? "")

  useEffect(() => {
    fetch("/haszno-login/status")
      .then((res) => res.json())
      .then((status) => setEnabled(status?.enabled === true))
      .catch(() => setEnabled(false))
  }, [])

  if (!enabled && !message) {
    return null
  }
  return (
    <div className="flex w-full flex-col items-center gap-y-3">
      {message && (
        <Text size="small" className="text-ui-fg-error text-center" role="alert">
          {message}
        </Text>
      )}
      {enabled && (
        <Button asChild variant="secondary" className="w-full">
          <a href="/haszno-login">Belépés Haszno-fiókkal</a>
        </Button>
      )}
    </div>
  )
}

export const config = defineWidgetConfig({
  zone: "login.after",
})

export default HasznoLoginWidget
