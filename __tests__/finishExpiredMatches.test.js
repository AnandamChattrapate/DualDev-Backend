import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// In-memory stand-in: the real module opens a Redis connection on import
const store = vi.hoisted(() => ({ keys: new Map(), active: new Map() }))
vi.mock("../config/matchmakingRedis.js", () => ({
  default: {
    get: async (k) => store.keys.get(k) ?? null,
    set: async (k, v, ...opts) => {
      if (opts.includes("NX") && store.keys.has(k)) return null
      store.keys.set(k, v)
      return "OK"
    },
    del: async (k) => Number(store.keys.delete(k)),
    ttl: async () => 500,
    zrem: async (_, id) => Number(store.active.delete(id)),
    zrangebyscore: async (_, _min, max) =>
      [...store.active].filter(([, endsAt]) => endsAt <= max).map(([id]) => id),
  },
}))
vi.mock("../models/MatchModel.js", () => ({ MatchModel: { create: vi.fn(async () => ({ _id: "doc" })) } }))
vi.mock("../models/UserModel.js", () => ({ default: { findById: vi.fn() } }))
vi.mock("../services/leaderboardService.js", () => ({ updatePlayerRating: vi.fn() }))
vi.mock("../services/userCache.js", () => ({ invalidateUserCache: vi.fn() }))
vi.mock("../utils/aiJudge.js", () => ({
  judgeMatch: vi.fn(async ({ playerA, playerB }) => ({
    winner: playerA.testsPassed > playerB.testsPassed ? playerA.userId : playerB.userId,
  })),
}))

import { MatchModel } from "../models/MatchModel.js"
import UserModel from "../models/UserModel.js"
import { finishExpiredMatches } from "../handlers/matchEndHandler.js"

const NOW = 1_800_000_000_000
const io = { to: () => ({ emit: vi.fn() }) }
let users

const addMatch = (id, endsAt, { withState = true } = {}) => {
  store.active.set(id, endsAt)
  if (!withState) return
  store.keys.set(`match:${id}`, JSON.stringify({
    matchId: id, startedAt: endsAt - 925_000, endsAt, status: "ongoing",
    problem: { id: "p1" },
    playerA: { userId: "a", testsPassed: 0, totalTests: 6 },
    playerB: { userId: "b", testsPassed: 6, totalTests: 6 },
  }))
}
const sweep = async () => {
  const done = finishExpiredMatches(io)
  await vi.advanceTimersByTimeAsync(1000)
  await done
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  vi.clearAllMocks()
  store.keys.clear()
  store.active.clear()
  users = Object.fromEntries(["a", "b"].map((id) => [id, {
    username: id, rating: 1000, totalMatches: 0, accuracy: 0, avgSolveTime: 0, solvedProblems: [], save: vi.fn(),
  }]))
  UserModel.findById.mockImplementation(async (id) => users[id])
})
afterEach(() => vi.useRealTimers())

describe("finishExpiredMatches", () => {
  it("saves the result and ratings when no browser reported the end", async () => {
    addMatch("m1", NOW - 120_000)
    await sweep()
    expect(MatchModel.create).toHaveBeenCalledTimes(1)
    expect(MatchModel.create.mock.calls[0][0]).toMatchObject({ matchId: "m1", winner: "b", problem: "p1", status: "finished" })
    expect([users.a.rating, users.b.rating]).toEqual([985, 1025])
    expect(store.active.size).toBe(0)
  })

  it("leaves running and just-ended matches for the browsers to report", async () => {
    addMatch("running", NOW + 60_000)
    addMatch("just-ended", NOW - 30_000)
    await sweep()
    expect(MatchModel.create).not.toHaveBeenCalled()
    expect(store.active.size).toBe(2)
  })

  it("does not process a match a browser already reported", async () => {
    addMatch("m1", NOW - 120_000)
    store.keys.set("match:ended:m1", "1")
    await sweep()
    expect(MatchModel.create).not.toHaveBeenCalled()
    expect(users.b.rating).toBe(1000)
  })

  it("saves once when two sweeps overlap", async () => {
    addMatch("m1", NOW - 120_000)
    await Promise.all([sweep(), sweep()])
    expect(MatchModel.create).toHaveBeenCalledTimes(1)
  })

  it("drops a never-accepted match whose state has expired, and still saves the next one", async () => {
    addMatch("unaccepted", NOW - 130_000, { withState: false })
    addMatch("m2", NOW - 120_000)
    await sweep()
    expect(MatchModel.create.mock.calls.map(([d]) => d.matchId)).toEqual(["m2"])
    expect(store.active.size).toBe(0)
  })
})
