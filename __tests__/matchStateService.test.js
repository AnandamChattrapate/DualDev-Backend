import { describe, it, expect, vi } from "vitest"

// matchmakingRedis connects to a real Redis instance as an import side effect
vi.mock("../config/matchmakingRedis.js", () => ({
  default: { set: vi.fn(), zadd: vi.fn() },
}))

import { createMatchState } from "../services/matchStateService.js"

describe("createMatchState problem id", () => {
  const base = { matchId: "m1", playerA: "a", playerB: "b" }

  it("keeps the id of a friend-room problem, which only carries _id", async () => {
    const state = await createMatchState({ ...base, problem: { _id: "p1", difficulty: "Easy" } })
    expect(state.problem.id).toBe("p1")
  })

  it("keeps the id of a ranked problem, which carries id", async () => {
    const state = await createMatchState({ ...base, problem: { id: "p2", difficulty: "Easy" } })
    expect(state.problem.id).toBe("p2")
  })
})
