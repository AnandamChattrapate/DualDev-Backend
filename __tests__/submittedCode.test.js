import { describe, it, expect, vi, beforeEach } from "vitest"

const mocks = vi.hoisted(() => ({ keys: new Map(), add: vi.fn(), complete: vi.fn() }))
vi.mock("../config/matchmakingRedis.js", () => ({
  default: {
    get: async (k) => mocks.keys.get(k) ?? null,
    set: async (k, v) => { mocks.keys.set(k, v); return "OK" },
    del: async (k) => mocks.keys.delete(k),
  },
}))
vi.mock("../producers/submissionQueue.js", () => ({ default: { add: mocks.add } }))
vi.mock("openai", () => ({
  default: class { chat = { completions: { create: mocks.complete } } },
}))

import { SubmissionRouter } from "../routes/SubmissionRouter.js"
import { mergePlayerData } from "../services/matchStateService.js"
import { judgeMatch } from "../utils/aiJudge.js"

const state = () => JSON.parse(mocks.keys.get("match:m1"))
const submit = async (body) => {
  const res = { status: vi.fn(() => res), json: vi.fn(() => res) }
  await SubmissionRouter.stack[0].route.stack[0].handle({ body }, res)
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.keys.clear()
  mocks.keys.set("match:m1", JSON.stringify({
    endsAt: Date.now() + 60_000, playerA: { userId: "a" }, playerB: { userId: "b" },
  }))
})

describe("submitted code", () => {
  it("is kept in the match when a player submits", async () => {
    await submit({ language: "python", code: "print(1)", matchId: "m1", userId: "a" })
    await vi.waitFor(() => expect(state().playerA).toMatchObject({ code: "print(1)", language: "python" }))
    expect(state().playerB.code).toBeUndefined()
  })

  it("is not stored for a practice run, which has no match", async () => {
    await submit({ language: "python", code: "print(1)", matchId: null, userId: "a" })
    expect(state().playerA.code).toBeUndefined()
  })

  it("still queues the submission when the match state is gone", async () => {
    mocks.keys.clear()
    const res = await submit({ language: "python", code: "x", matchId: "m1", userId: "a" })
    expect(mocks.add).toHaveBeenCalledTimes(1)
    expect(res.status).toHaveBeenCalledWith(200)
  })

  it("is replaced by the final code but not erased by an empty one", async () => {
    await mergePlayerData({ matchId: "m1", userId: "a", code: "v1", language: "python" })
    await mergePlayerData({ matchId: "m1", userId: "a", code: null, language: null })
    expect(state().playerA).toMatchObject({ code: "v1", language: "python" })
    await mergePlayerData({ matchId: "m1", userId: "a", code: "v2" })
    expect(state().playerA.code).toBe("v2")
  })

  it("is never attributed to player B for an unknown user", async () => {
    await mergePlayerData({ matchId: "m1", userId: "stranger", code: "bad" })
    expect(state().playerB.code).toBeUndefined()
  })
})

describe("judge prompt", () => {
  it("separates missing code from no submission", async () => {
    mocks.complete.mockResolvedValue({ choices: [{ message: { content: '{"winner":"playerB"}' } }] })
    await judgeMatch({
      problem: { title: "T", difficulty: "Easy" },
      playerA: { userId: "a", testsPassed: 1, totalTests: 6, submissionCount: 1 },
      playerB: { userId: "b", testsPassed: 6, totalTests: 6, submissionCount: 0 },
    })
    const prompt = mocks.complete.mock.calls[0][0].messages[1].content
    const [a, b] = prompt.split("Player B:")
    expect(a).toContain("Submitted, but the code is unavailable")
    expect(b).toContain("No code submitted")
  })
})
