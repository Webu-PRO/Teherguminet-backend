/** Above this share the list is more likely cut short than the shelf empty. */
const MAX_SOLD_OUT_SHARE = 0.5

export type TomketShelfItem = {
  internalId: string
  inventoryItemId: string
  stocked: number
}

/**
 * The supplier's stock list holds only what is in stock (API docs 4.2), so a
 * tyre we still show as stocked that is missing from it has run out. When more
 * than half of the stocked tyres are missing, the list itself is suspect:
 * `suspicious` is true and nothing may be set to zero.
 */
export const findTomketSoldOut = (
  shelf: TomketShelfItem[],
  feedIds: Set<string>
): { soldOut: TomketShelfItem[]; suspicious: boolean } => {
  const stocked = shelf.filter((item) => item.stocked > 0)
  const soldOut = stocked.filter((item) => !feedIds.has(item.internalId))
  return {
    soldOut,
    suspicious: soldOut.length > stocked.length * MAX_SOLD_OUT_SHARE,
  }
}
