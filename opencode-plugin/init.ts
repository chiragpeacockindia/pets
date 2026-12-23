import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { SPECIES, buildFrame } from "./art.ts"
import type { Mode, Pet } from "./art.ts"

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

export default plugin.defineWindow((ctx) => {
  const Windows = ctx.GetService("Windows")
  const Store = ctx.GetService("Store")
  const Toast = ctx.GetService("Toast")
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")

  const paused = Store.Memory("paused", false)
  const activeStore = Store.Memory("active", 0)
  const frame = ctx.CreateSignal()
  const uiTick = ctx.CreateSignal()

  let alive = true
  let visible = false
  let spawned = false
  let time = 0
  let lastSwitch = 0
  let mode: Mode = "idle"
  let lastMode: Mode = "idle"

  let area: Area = { left: 0, top: 0, right: 1280, bottom: 800, w: 1280, h: 800 }

  // ----- session activity -> pet mood -------------------------------------

  const executing = new Set<string>()
  const statuses = new Map<string, string>()
  let celebrateUntil = -1
  let sadUntil = -1

  function payloadOf(ev: any) {
    const d = ev && ev.data
    if (d && typeof d === "object") {
      if ("sessionID" in d) return d
      if (d.data && typeof d.data === "object") return d.data
    }
    return d || {}
  }

  // `session.status` carries `{ type: "busy" | "idle" | "retry" }`; older payloads carry a plain string.
  function statusOf(data: any) {
    const st = data && data.status
    if (typeof st === "string") return st
    if (st && typeof st === "object") return String(st.type || st.status || "")
    return ""
  }

  function computeMode(): Mode {
    if (executing.size > 0) return "working"
    let busy = false
    let waiting = false
    for (const s of statuses.values()) {
      if (s === "busy" || s === "retry") busy = true
      else if (s === "waiting-permission" || s === "waiting-question") waiting = true
    }
    if (busy) return "working"
    if (waiting) return "waiting"
    if (time < sadUntil) return "sad"
    if (time < celebrateUntil) return "happy"
    return "idle"
  }

  // ----- the pack (only one is out at a time) -----------------------------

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

  let activeIdx = Math.min(pets.length - 1, Math.max(0, Math.floor(num(activeStore.Get(), 0))))
  function activePet() {
    return pets[activeIdx]
  }

  function findDisplay() {
    let displays: any[] = []
    try {
      displays = Windows.Displays() || []
    } catch {
      displays = []
    }
    if (!displays.length) return null
    let parent: any = null
    try {
      parent = Windows.ParentBounds()
    } catch {
      parent = null
    }
    if (parent) {
      const px = num(parent.x, 0) + num(parent.width, 0) / 2
      const py = num(parent.y, 0) + num(parent.height, 0) / 2
      const hit = displays.find((d) => {
        const x = num(d.x, 0)
        const y = num(d.y, 0)
        return px >= x && px <= x + num(d.width, 0) && py >= y && py <= y + num(d.height, 0)
      })
      if (hit) return hit
    }
    return displays.find((d) => d.primary) || displays[0]
  }

  function areaFor(d: any): Area {
    if (!d) return area
    const w = Math.max(100, num(d.width, 1280))
    const h = Math.max(100, num(d.height, 800))
    const dx = num(d.x, 0)
    const dy = num(d.y, 0)
    const left = Math.max(0, Math.min(w, num(d.workX, dx) - dx))
    const top = Math.max(0, Math.min(h, num(d.workY, dy) - dy))
    const right = Math.max(left + 100, Math.min(w, left + num(d.workWidth, w)))
    const bottom = Math.max(top + 100, Math.min(h, top + num(d.workHeight, h)))
    return { left, top, right, bottom, w, h }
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
    lastSwitch = time
  }

  function clampPets() {
    for (const p of pets) {
      const b = bounds(p)
      p.x = Math.min(b.maxX, Math.max(b.minX, p.x))
      p.y = Math.min(b.maxY, Math.max(b.minY, p.y))
      pickTarget(p, mode)
    }
  }

  function describePet(p: Pet) {
    return `${p.name} is out on the screen`
  }

  function setActive(index: number, announce: boolean) {
    const next = ((index % pets.length) + pets.length) % pets.length
    if (next === activeIdx) return false
    activeIdx = next
    activeStore.Set(next)
    lastSwitch = time
    const p = activePet()
    p.hop = 0.45
    p.wait = 0
    p.vx = 0
    p.vy = 0
    pickTarget(p, mode)
    if (announce) Toast.Info(`${p.name} is out`, describePet(p))
    frame.Fire()
    return true
  }

  function nextPet(announce: boolean) {
    if (setActive(activeIdx + 1, announce)) return
    if (announce) Toast.Info("Only one pet at a time", `${activePet().name} is already out.`)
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
    if (spawned && time - lastSwitch >= CYCLE_SECONDS) nextPet(false)
    const next = computeMode()
    if (next !== lastMode) {
      lastMode = next
      for (const p of pets) {
        p.wait = 0
        pickTarget(p, next)
      }
    }
    mode = next
    updatePet(activePet(), dt)
  }

  // ----- window stage ------------------------------------------------------

  function openStage() {
    const d = findDisplay()
    if (d) area = areaFor(d)
    if (!spawned) {
      spawn()
      spawned = true
    } else {
      clampPets()
    }
    visible = true
    Windows.Open("stage", {
      x: d ? num(d.x, 0) : 0,
      y: d ? num(d.y, 0) : 0,
      width: d ? num(d.width, area.w) : area.w,
      height: d ? num(d.height, area.h) : area.h,
      alwaysOnTop: true,
      clickThrough: true,
    })
    frame.Fire()
    uiTick.Fire()
  }

  function hideStage() {
    visible = false
    Windows.Close("stage")
    frame.Fire()
    uiTick.Fire()
  }

  ctx.AddWindow({
    id: "stage",
    title: "Pets",
    width: area.w,
    height: area.h,
    minWidth: 240,
    minHeight: 240,
    resizable: false,
    alwaysOnTop: true,
    frameless: true,
    transparent: true,
    clickThrough: true,
    onClose: () => {
      visible = false
    },
    render: (view, props) => {
      return view.Memo("pets-stage", frame.Version(), () => {
        const W = num(props.width, 0) > 0 ? num(props.width, 0) : area.w
        const H = num(props.height, 0) > 0 ? num(props.height, 0) : area.h
        if (Math.abs(W - area.w) > 1 || Math.abs(H - area.h) > 1) {
          area.w = W
          area.h = H
          if (spawned) clampPets()
        }
        return ui.canvas({ w: W, h: H, viewBox: [W, H], shapes: buildFrame([activePet()], mode, time) })
      })
    },
  })

  // ----- controls ----------------------------------------------------------

  paused.Changed.Connect(() => uiTick.Fire())

  function setPaused(v: boolean, announce: boolean) {
    if (paused.Get() === v) return
    paused.Set(v)
    uiTick.Fire()
    frame.Fire()
    if (announce) {
      if (v) Toast.Info("Pets paused", "They stay right where they are until you resume.")
      else Toast.Info("Pets are awake", "Back to roaming.")
    }
  }

  function statusText() {
    const p = activePet()
    if (paused.Get()) return `Pets paused (${p.name})`
    return `Pets: ${p.name} is ${mode}`
  }

  function pickSpecies(name: string) {
    const idx = BY_NAME[name]
    if (idx === undefined) return false
    setActive(idx, false)
    const p = activePet()
    Toast.Info(`${p.name} is out`, describePet(p))
    return true
  }

  ctx.AddTitlebarItem({
    id: "pets-pause",
    alwaysInTitlebar: true,
    show: () => {
      if (!visible) return null
      const p = activePet()
      const isPaused = paused.Get()
      return {
        icon: "pets:paw",
        label: isPaused ? "Pets paused" : mode === "working" ? `${p.name} working` : p.name,
        title: isPaused
          ? "Resume pets"
          : mode === "waiting"
            ? `${p.name} needs you`
            : `Pause pets (${p.name})`,
        pressed: isPaused,
      }
    },
    run: () => setPaused(!paused.Get(), true),
  })

  ctx.AddCommand({
    id: "toggle",
    title: "Pets: Pause or resume",
    description: "Freeze the desktop pet in place, or wake it up again",
    keywords: "pet pets pause resume stop start freeze play pikachu charizard greninja lucario mewtwo pokemon next switch",
    group: "Pets",
    bind: "mod+alt+p",
    slash: { name: "pets", arguments: true },
    run: (input?: string) => {
      const arg = String(input ?? "").trim().toLowerCase()
      if (arg === "pause" || arg === "stop" || arg === "freeze") {
        setPaused(true, true)
        return
      }
      if (arg === "resume" || arg === "play" || arg === "start" || arg === "wake") {
        if (paused.Get()) setPaused(false, true)
        else Toast.Info("Pets are already awake", statusText())
        return
      }
      if (arg === "hide" || arg === "off" || arg === "close") {
        hideStage()
        Toast.Info("Pets hidden", "Run /pets show when you want them back.")
        return
      }
      if (arg === "show" || arg === "on" || arg === "open") {
        openStage()
        Toast.Info("Pets are back", statusText())
        return
      }
      if (arg === "next" || arg === "switch") {
        nextPet(true)
        return
      }
      if (arg === "status") {
        Toast.Info(statusText(), paused.Get() ? "Run /pets resume to wake them." : "Run /pets pause to freeze them.")
        return
      }
      if (pickSpecies(arg)) return
      if (arg === "" || arg === "toggle") {
        setPaused(!paused.Get(), true)
        return
      }
      Toast.Info(
        "Pets",
        "Try /pets pause, resume, next, show, hide, status, or a name: pikachu, charizard, greninja, lucario, mewtwo.",
      )
    },
  })

  ctx.AddCommand({
    id: "next",
    title: "Pets: Next pet",
    description: "Swap the pet on screen for the next one",
    keywords: "pet pets next switch change cycle pikachu charizard greninja lucario mewtwo pokemon",
    group: "Pets",
    run: () => nextPet(true),
  })

  ctx.AddCommand({
    id: "hide",
    title: "Pets: Hide pet",
    description: "Remove the pet from the screen without closing the plugin",
    group: "Pets",
    run: () => hideStage(),
  })

  ctx.AddCommand({
    id: "show",
    title: "Pets: Show pet",
    description: "Bring the desktop pet back onto the screen",
    group: "Pets",
    run: () => openStage(),
  })

  ctx.AddSetting({
    id: "pause-pets",
    title: "Pause pet",
    description: "Freeze the desktop pet in place until you turn this off",
    keywords: "pets pet pause freeze stop",
    render: (view) => {
      return view.Memo("pets-setting", `${paused.Version()}:${uiTick.Version()}`, () =>
        ui.switch({
          checked: paused.Get(),
          onChange: view.Handler((ev) => {
            setPaused(!!ev.checked, false)
          }),
        }),
      )
    },
  })

  // ----- session events ----------------------------------------------------

  // Pick up whatever is already running when the plugin loads.
  try {
    for (const s of Sessions.List({ server: "*" }) || []) {
      if (!s || !s.id) continue
      if (s.busy || s.status === "busy") statuses.set(s.id, "busy")
      else if (s.status === "waiting-permission" || s.status === "waiting-question") statuses.set(s.id, s.status)
    }
  } catch {
    // ignore
  }

  const events = Server.OnEvent("session.", { allServers: true })
  events.Connect((ev: any) => {
    const type = String((ev && ev.type) || "")
    const data = payloadOf(ev)
    const sid = data && typeof data.sessionID === "string" ? data.sessionID : ""
    if (type === "session.execution.started") {
      if (sid) executing.add(sid)
      sadUntil = -1
    } else if (type === "session.execution.succeeded") {
      if (sid) executing.delete(sid)
      celebrateUntil = time + 3.4
      sadUntil = -1
    } else if (type === "session.execution.failed") {
      if (sid) executing.delete(sid)
      sadUntil = time + 4.2
      celebrateUntil = -1
    } else if (type === "session.execution.interrupted") {
      if (sid) executing.delete(sid)
    } else if (type === "session.status") {
      const st = statusOf(data)
      if (!sid) return
      if (st === "busy" || st === "retry") {
        statuses.set(sid, "busy")
        sadUntil = -1
      } else if (st === "waiting-permission" || st === "waiting-question") {
        statuses.set(sid, st)
      } else if (st === "error") {
        statuses.delete(sid)
        sadUntil = time + 4.5
      } else {
        statuses.delete(sid)
      }
    } else if (type === "session.idle") {
      if (sid) {
        executing.delete(sid)
        statuses.delete(sid)
      }
    } else if (type === "session.tool.called") {
      const p = activePet()
      if (p.hop <= 0) {
        p.hop = 0.35
        p.wait = 0
      }
    }
  })

  // ----- lifecycle ---------------------------------------------------------

  ctx.Disposing.Connect(() => {
    alive = false
    visible = false
  })

  openStage()

  task.spawn(async () => {
    while (alive) {
      if (paused.Get() || !visible) {
        await task.wait(0.1)
        continue
      }
      const dt = await task.wait(1 / 60)
      if (!alive) break
      update(Math.min(Math.max(dt, 0), 0.05))
      frame.Fire()
    }
  })
})
