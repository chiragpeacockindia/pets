// Codex Pets overlay runtime.
// Simulation + mood logic ported from the OpenCode pets plugin, with the
// CanvasOps from art.ts painted onto a transparent HTML canvas inside a
// WKWebView. Swift talks to this file through window.PetsBridge and receives
// state updates through window.webkit.messageHandlers.pets.

import { SPECIES, buildFrame } from "./art"
import type { Mode, Pet } from "./art"

type Area = { left: number; top: number; right: number; bottom: number; w: number; h: number }

const rnd = (a: number, b: number) => a + Math.random() * (b - a)
const num = (v: any, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback)

// One pet stays on screen at a time; it hands the stage to the next one after this long.
const CYCLE_SECONDS = 45

const BY_NAME: Record<string, number> = {
  pikachu: 0,
  pika: 0,
  charizard: 1,
  char: 1,
  greninja: 2,
  lucario: 3,
  mewtwo: 4,
}

const canvas = document.getElementById("c") as HTMLCanvasElement
const g = canvas.getContext("2d")!

let viewW = Math.max(1, window.innerWidth)
let viewH = Math.max(1, window.innerHeight)
let area: Area = { left: 0, top: 0, right: viewW, bottom: viewH, w: viewW, h: viewH }

function post(msg: Record<string, any>) {
  try {
    ;(window as any).webkit?.messageHandlers?.pets?.postMessage(msg)
  } catch {
    // not hosted in the app (e.g. plain browser preview)
  }
}

window.addEventListener("error", (e) => post({ type: "log", msg: `JS error: ${e.message} @${e.lineno}:${e.colno}` }))
window.addEventListener("unhandledrejection", (e: any) =>
  post({ type: "log", msg: `JS rejection: ${(e.reason && e.reason.message) || e.reason}` }),
)

// ----- canvas painting -------------------------------------------------------

function resizeCanvas() {
  viewW = Math.max(1, window.innerWidth)
  viewH = Math.max(1, window.innerHeight)
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const pw = Math.round(viewW * dpr)
  const ph = Math.round(viewH * dpr)
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function roundRectPath(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2))
  g.beginPath()
  if (rr <= 0.01) {
    g.rect(x, y, w, h)
    return
  }
  g.moveTo(x + rr, y)
  g.lineTo(x + w - rr, y)
  g.quadraticCurveTo(x + w, y, x + w, y + rr)
  g.lineTo(x + w, y + h - rr)
  g.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  g.lineTo(x + rr, y + h)
  g.quadraticCurveTo(x, y + h, x, y + h - rr)
  g.lineTo(x, y + rr)
  g.quadraticCurveTo(x, y, x + rr, y)
  g.closePath()
}

function pathPoints(points: number[][], close: boolean) {
  g.beginPath()
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (i === 0) g.moveTo(p[0], p[1])
    else g.lineTo(p[0], p[1])
  }
  if (close) g.closePath()
}

function paint(ops: any[]) {
  g.clearRect(0, 0, viewW, viewH)
  for (const op of ops) {
    switch (op.kind) {
      case "circle": {
        const [cx, cy] = op.center
        g.beginPath()
        g.arc(cx, cy, op.radius, 0, Math.PI * 2)
        if (op.fill) {
          g.fillStyle = op.fill
          g.fill()
        }
        if (op.stroke) {
          g.strokeStyle = op.stroke
          g.lineWidth = op.strokeWidth ?? 1.5
          g.stroke()
        }
        break
      }
      case "rect": {
        const [x, y, w, h] = op.rect
        roundRectPath(x, y, w, h, op.radius ?? 0)
        if (op.fill) {
          g.fillStyle = op.fill
          g.fill()
        }
        if (op.stroke) {
          g.strokeStyle = op.stroke
          g.lineWidth = op.strokeWidth ?? 1.5
          g.stroke()
        }
        break
      }
      case "polygon": {
        pathPoints(op.points, true)
        if (op.fill) {
          g.fillStyle = op.fill
          g.fill()
        }
        if (op.stroke) {
          g.strokeStyle = op.stroke
          g.lineWidth = op.strokeWidth ?? 1.2
          g.stroke()
        }
        break
      }
      case "polyline": {
        pathPoints(op.points, false)
        g.strokeStyle = op.color
        g.lineWidth = op.width ?? 1
        g.lineCap = op.cap ?? "butt"
        g.lineJoin = op.join ?? "miter"
        g.stroke()
        break
      }
    }
  }
}

// ----- mood / Codex hooks ----------------------------------------------------

// Per-session state reported by Codex hooks. `working` wins over `waiting`,
// matching the OpenCode plugin's mode precedence.
const sessions = new Map<string, "working" | "waiting">()
let celebrateUntil = -1
let sadUntil = -1
let mode: Mode = "idle"
let lastMode: Mode = "idle"

const TEST_KEY = "__test__"

function hasWorking() {
  for (const s of sessions.values()) if (s === "working") return true
  return false
}

function hasWaiting() {
  for (const s of sessions.values()) if (s === "waiting") return true
  return false
}

function computeMode(): Mode {
  if (hasWorking()) return "working"
  if (hasWaiting()) return "waiting"
  if (time < sadUntil) return "sad"
  if (time < celebrateUntil) return "happy"
  return "idle"
}

function hop(duration: number) {
  const p = activePet()
  if (p.hop <= 0) {
    p.hop = duration
    p.wait = 0
  }
}

function applyTestMood(mood: string) {
  sessions.clear()
  celebrateUntil = -1
  sadUntil = -1
  switch (mood) {
    case "working":
      sessions.set(TEST_KEY, "working")
      break
    case "waiting":
      sessions.set(TEST_KEY, "waiting")
      break
    case "happy":
      celebrateUntil = time + 8
      break
    case "sad":
      sadUntil = time + 8
      break
    default:
      break
  }
  refreshMode()
}

function handleHook(raw: any) {
  if (!raw || typeof raw !== "object") return
  const ev = String(raw.hook_event_name || raw.hookEventName || raw.event || raw.type || "")
  const sid = String(raw.session_id || raw.sessionId || raw.thread_id || "default")
  if (ev === "_test") {
    applyTestMood(String(raw.mood || "idle"))
    return
  }
  // Any real Codex event ends a menu-triggered test mood.
  sessions.delete(TEST_KEY)

  switch (ev) {
    case "UserPromptSubmit": {
      sessions.set(sid, "working")
      sadUntil = -1
      break
    }
    case "PreToolUse":
    case "PostToolUse": {
      sessions.set(sid, "working")
      sadUntil = -1
      if (ev === "PreToolUse") hop(0.35)
      break
    }
    case "PermissionRequest": {
      sessions.set(sid, "waiting")
      hop(0.35)
      break
    }
    case "PreCompact":
    case "PostCompact": {
      sessions.set(sid, "working")
      break
    }
    case "Stop": {
      sessions.delete(sid)
      celebrateUntil = time + 3.4
      sadUntil = -1
      break
    }
    case "Interrupt":
    case "SessionEnd": {
      sessions.delete(sid)
      break
    }
    case "SessionStart":
    case "SubagentStart": {
      // SessionStart fires for startup/resume/clear/compact; only greet with a hop.
      hop(0.3)
      break
    }
    case "SubagentStop": {
      break
    }
    default: {
      post({ type: "log", msg: `JS unknown hook event: ${ev}` })
      break
    }
  }
  refreshMode()
}

function refreshMode() {
  // Update `mode` right away so state callbacks (menubar) don't wait for the next frame.
  const next = computeMode()
  if (next !== lastMode) {
    lastMode = next
    for (const p of pets) {
      p.wait = 0
      pickTarget(p, next)
    }
    post({ type: "log", msg: `mode -> ${next}` })
  }
  mode = next
  publishState()
}

// ----- the pack (only one is out at a time) ----------------------------------

let alive = true
let paused = false
let visible = true
let spawned = false
let dirty = true
let time = 0
let lastSwitch = 0

const seeds = [0.13, 0.41, 0.67, 0.29, 0.53]
const pets: Pet[] = SPECIES.map((cfg, i) => ({
  idx: i,
  ...cfg,
  x: 0,
  y: 0,
  vx: 0,
  vy: 0,
  tx: 0,
  ty: 0,
  facing: i % 2 === 0 ? 1 : -1,
  age: 0,
  wait: rnd(0.2, 1.6),
  hop: 0,
  seed: seeds[i] ?? 0.2 + i * 0.17,
}))

let activeIdx = 0
function activePet() {
  return pets[activeIdx]
}

function bounds(p: Pet) {
  const pad = 44 * (p.size / 72)
  const minX = area.left + pad
  const maxX = Math.max(minX, area.right - pad)
  const minY = area.top + 78
  const maxY = Math.max(minY, area.bottom - 46)
  return { minX, maxX, minY, maxY }
}

function pickTarget(p: Pet, m: Mode) {
  const b = bounds(p)
  if (m === "working" || m === "happy") {
    p.tx = Math.min(b.maxX, Math.max(b.minX, p.x + rnd(-340, 340)))
    p.ty = Math.min(b.maxY, Math.max(b.minY, p.y + rnd(-230, 230)))
  } else {
    p.tx = rnd(b.minX, b.maxX)
    p.ty = rnd(b.minY, b.maxY)
  }
}

function spawn() {
  resizeCanvas()
  for (const p of pets) {
    const b = bounds(p)
    p.x = rnd(b.minX, b.maxX)
    p.y = rnd(b.minY, b.maxY)
    p.vx = 0
    p.vy = 0
    p.wait = rnd(0.25, 1.3)
    p.hop = 0
    pickTarget(p, "idle")
  }
  spawned = true
  lastSwitch = time
  dirty = true
}

function clampPets() {
  for (const p of pets) {
    const b = bounds(p)
    p.x = Math.min(b.maxX, Math.max(b.minX, p.x))
    p.y = Math.min(b.maxY, Math.max(b.minY, p.y))
    pickTarget(p, mode)
  }
  dirty = true
}

function setActive(index: number, forceHop: boolean) {
  const next = ((index % pets.length) + pets.length) % pets.length
  if (next === activeIdx) {
    if (forceHop) hop(0.45)
    publishState()
    return false
  }
  activeIdx = next
  lastSwitch = time
  const p = activePet()
  p.hop = 0.45
  p.wait = 0
  p.vx = 0
  p.vy = 0
  pickTarget(p, mode)
  dirty = true
  publishState()
  return true
}

function nextPet() {
  setActive(activeIdx + 1, true)
}

function updatePet(p: Pet, dt: number) {
  const working = mode === "working"
  const happy = mode === "happy"
  const base = 64 * p.speed
  const maxSpeed = working
    ? base * 2.5
    : happy
      ? base * 2.1
      : mode === "waiting"
        ? base * 0.45
        : mode === "sad"
          ? base * 0.35
          : base * 0.85

  let dvx = 0
  let dvy = 0

  if (p.hop > 0) p.hop = Math.max(0, p.hop - dt)

  if (p.wait > 0) {
    p.wait = Math.max(0, p.wait - dt)
  } else {
    const dx = p.tx - p.x
    const dy = p.ty - p.y
    const dist = Math.hypot(dx, dy)
    if (dist < 16) {
      p.wait = working ? rnd(0.08, 0.35) : happy ? rnd(0.1, 0.4) : rnd(1.1, 3.6)
      pickTarget(p, mode)
    } else {
      dvx = (dx / dist) * maxSpeed
      dvy = (dy / dist) * maxSpeed
    }
  }

  const ease = Math.min(1, dt * (working || happy ? 6.5 : 3.4))
  p.vx += (dvx - p.vx) * ease
  p.vy += (dvy - p.vy) * ease
  p.x += p.vx * dt
  p.y += p.vy * dt

  const b = bounds(p)
  let hit = false
  if (p.x < b.minX) {
    p.x = b.minX
    p.vx = Math.abs(p.vx) * 0.4
    hit = true
  } else if (p.x > b.maxX) {
    p.x = b.maxX
    p.vx = -Math.abs(p.vx) * 0.4
    hit = true
  }
  if (p.y < b.minY) {
    p.y = b.minY
    p.vy = Math.abs(p.vy) * 0.4
    hit = true
  } else if (p.y > b.maxY) {
    p.y = b.maxY
    p.vy = -Math.abs(p.vy) * 0.4
    hit = true
  }
  if (hit) pickTarget(p, mode)

  if (p.vx > 14) p.facing = 1
  else if (p.vx < -14) p.facing = -1

  p.age += dt
}

function update(dt: number) {
  time += dt
  if (spawned && time - lastSwitch >= CYCLE_SECONDS) nextPet()
  const next = computeMode()
  if (next !== lastMode) {
    lastMode = next
    for (const p of pets) {
      p.wait = 0
      pickTarget(p, next)
    }
    post({ type: "log", msg: `mode -> ${next}` })
  }
  mode = next
  updatePet(activePet(), dt)
  publishState()
}

function render() {
  resizeCanvas()
  const ops = buildFrame([activePet()], mode, time)
  paint(ops)
}

// ----- state -> Swift menubar ------------------------------------------------

let lastPublished = ""
function publishState() {
  const st = {
    type: "state",
    active: activeIdx,
    mode,
    paused,
    hidden: !visible,
    pending: sessions.size,
  }
  const s = JSON.stringify(st)
  if (s === lastPublished) return
  lastPublished = s
  post(st)
}

// ----- commands from Swift ---------------------------------------------------

function setArea(a: any) {
  const next: Area = {
    left: num(a.left, 0),
    top: num(a.top, 0),
    right: num(a.right, viewW),
    bottom: num(a.bottom, viewH),
    w: num(a.w, viewW),
    h: num(a.h, viewH),
  }
  area = next
  canvas.style.width = `${viewW}px`
  canvas.style.height = `${viewH}px`
  resizeCanvas()
  if (spawned) clampPets()
  dirty = true
}

function cmd(name: string, arg?: any) {
  switch (name) {
    case "pause":
      paused = true
      dirty = true
      break
    case "resume":
      paused = false
      dirty = true
      break
    case "togglePause":
      paused = !paused
      dirty = true
      break
    case "next":
      nextPet()
      break
    case "setActive":
      setActive(num(arg, 0), true)
      break
    case "pickByName": {
      const idx = BY_NAME[String(arg || "").toLowerCase()]
      if (idx !== undefined) setActive(idx, true)
      break
    }
    case "testMood":
      applyTestMood(String(arg || "idle"))
      hop(0.3)
      break
    case "hide":
      visible = false
      break
    case "show":
      visible = true
      if (!spawned) spawn()
      dirty = true
      break
    case "reset":
      sessions.clear()
      celebrateUntil = -1
      sadUntil = -1
      refreshMode()
      dirty = true
      break
    case "debug":
      debugStats()
      break
  }
  publishState()
}

function debugStats() {
  // Draw statistics for troubleshooting (used by /cmd?name=debug; not on the hot path).
  dirty = true
  render()
  const w = canvas.width
  const h = canvas.height
  const img = g.getImageData(0, 0, w, h).data
  let painted = 0
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      if (img[(y * w + x) * 4 + 3] > 16) {
        painted++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  const p = activePet()
  post({
    type: "log",
    msg: `DEBUG canvas=${w}x${h} paintedSamples=${painted} bbox=${minX},${minY}-${maxX},${maxY} time=${time.toFixed(2)} pet=${p.name}@${p.x.toFixed(0)},${p.y.toFixed(0)} mode=${mode} dpr=${window.devicePixelRatio} area=${JSON.stringify(area)}`,
  })
}

function eventJson(json: string) {
  try {
    handleHook(JSON.parse(json))
  } catch (e: any) {
    post({ type: "log", msg: `JS eventJson failed: ${(e && e.message) || e}` })
  }
}

;(window as any).PetsBridge = {
  setArea,
  cmd,
  eventJson,
  event: handleHook,
  debug: debugStats,
  getState: () => ({ active: activeIdx, mode, paused, hidden: !visible, time, area, pets: pets.length }),
}

// ----- main loop -------------------------------------------------------------

let lastTs = 0
function loop(ts: number) {
  requestAnimationFrame(loop)
  if (!alive) return
  if (lastTs === 0) {
    lastTs = ts
    if (dirty) {
      render()
      dirty = false
    }
    return
  }
  const dtRaw = (ts - lastTs) / 1000
  lastTs = ts
  if (paused || !visible) {
    if (dirty) {
      render()
      dirty = false
    }
    return
  }
  const dt = Math.min(Math.max(dtRaw, 0), 0.05)
  update(dt)
  render()
  dirty = false
}

window.addEventListener("resize", () => {
  resizeCanvas()
  dirty = true
})

resizeCanvas()
spawn()
mode = computeMode()
lastMode = mode
paint(buildFrame([activePet()], mode, time))
requestAnimationFrame(loop)
post({ type: "ready" })
publishState()
