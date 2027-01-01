import { findTomketSoldOut } from "../tomket-sold-out"

const item = (internalId: string, stocked = 1) => ({
  internalId,
  inventoryItemId: `iitem_${internalId}`,
  stocked,
})

describe("findTomketSoldOut", () => {
  it("finds the stocked tyres the supplier no longer lists", () => {
    const result = findTomketSoldOut(
      [item("1"), item("2"), item("3"), item("4", 0)],
      new Set(["1", "3"])
    )
    expect(result.soldOut.map((entry) => entry.internalId)).toEqual(["2"])
    expect(result.suspicious).toBe(false)
  })

  it("distrusts a list that would empty more than half of the shelf", () => {
    const shelf = [item("1"), item("2"), item("3")]
    expect(findTomketSoldOut(shelf, new Set(["1"])).suspicious).toBe(true)
    expect(findTomketSoldOut(shelf, new Set()).suspicious).toBe(true)
  })

  it("has nothing to do for an empty shelf", () => {
    expect(findTomketSoldOut([], new Set())).toEqual({
      soldOut: [],
      suspicious: false,
    })
  })
})
