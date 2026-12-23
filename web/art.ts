// Vector artwork + animation drawing for Codex Pets (ported from the OpenCode pets plugin).
// buildFrame() returns drawing ops in window-local logical points; overlay.ts paints them on a 2D canvas.

// Standalone (Codex Pets) port: colors are plain CSS strings for the HTML canvas.
const ui = { hex: (h: string) => h }

export type Mode = "idle" | "working" | "waiting" | "happy" | "sad"
export type Species = "pikachu" | "charizard" | "greninja" | "lucario" | "mewtwo"

export type Pet = {
  idx: number
  species: Species
  name: string
  size: number
  speed: number
  x: number
  y: number
  vx: number
  vy: number
  tx: number
  ty: number
  facing: number
  age: number
  wait: number
  hop: number
  seed: number
}

export const SPECIES: { species: Species; name: string; size: number; speed: number }[] = [
  { species: "pikachu", name: "Pikachu", size: 68, speed: 1.08 },
  { species: "charizard", name: "Charizard", size: 82, speed: 0.96 },
  { species: "greninja", name: "Greninja", size: 74, speed: 1.22 },
  { species: "lucario", name: "Lucario", size: 74, speed: 1.04 },
  { species: "mewtwo", name: "Mewtwo", size: 78, speed: 0.9 },
]

const colorCache = new Map<string, any>()
function c(hex: string) {
  let v = colorCache.get(hex)
  if (!v) {
    v = ui.hex(hex)
    colorCache.set(hex, v)
  }
  return v
}

function circle(x: number, y: number, r: number, fill: string, stroke?: string, sw?: number) {
  const op: any = { kind: "circle", center: [x, y], radius: Math.max(0.1, r), fill: c(fill) }
  if (stroke) {
    op.stroke = c(stroke)
    op.strokeWidth = sw ?? 1.5
  }
  return op
}

function ring(x: number, y: number, r: number, stroke: string, sw: number) {
  return { kind: "circle", center: [x, y], radius: Math.max(0.1, r), stroke: c(stroke), strokeWidth: sw }
}

function rect(x: number, y: number, w: number, h: number, r: number, fill: string, stroke?: string, sw?: number) {
  const op: any = { kind: "rect", rect: [x, y, w, h], radius: Math.max(0, r), fill: c(fill) }
  if (stroke) {
    op.stroke = c(stroke)
    op.strokeWidth = sw ?? 1.5
  }
  return op
}

function poly(points: number[][], fill: string, stroke?: string, sw?: number) {
  const op: any = { kind: "polygon", points, fill: c(fill) }
  if (stroke) {
    op.stroke = c(stroke)
    op.strokeWidth = sw ?? 1.2
  }
  return op
}

function polyline(points: number[][], color: string, width: number) {
  return { kind: "polyline", points, color: c(color), width, cap: "round", join: "round" }
}

function star(x: number, y: number, s: number, color: string) {
  const a = s * 0.3
  return poly(
    [
      [x, y - s],
      [x + a, y - a],
      [x + s, y],
      [x + a, y + a],
      [x, y + s],
      [x - a, y + a],
      [x - s, y],
      [x - a, y - a],
    ],
    color,
  )
}

function flame(ops: any[], fx: number, fy: number, r0: number, t: number, tier: "big" | "small") {
  const sway = Math.sin(t * 16 + fx * 0.3) * r0 * 0.35
  const lift = r0 * (tier === "big" ? 2.7 : 2.1)
  // outer red-orange
  ops.push(circle(fx, fy + r0 * 0.15, r0, "#ff5d3d"))
  ops.push(
    poly(
      [
        [fx - r0 * 0.95, fy + r0 * 0.1],
        [fx + sway * 1.2, fy - lift],
        [fx + r0 * 0.95, fy + r0 * 0.1],
      ],
      "#ff5d3d",
    ),
  )
  // middle orange
  ops.push(circle(fx, fy + r0 * 0.2, r0 * 0.68, "#ff9d3d"))
  ops.push(
    poly(
      [
        [fx - r0 * 0.62, fy + r0 * 0.15],
        [fx + sway, fy - lift * 0.72],
        [fx + r0 * 0.62, fy + r0 * 0.15],
      ],
      "#ff9d3d",
    ),
  )
  // core yellow
  ops.push(circle(fx, fy + r0 * 0.25, r0 * 0.36, "#ffe066"))
  ops.push(
    poly(
      [
        [fx - r0 * 0.32, fy + r0 * 0.2],
        [fx + sway * 0.6, fy - lift * 0.4],
        [fx + r0 * 0.32, fy + r0 * 0.2],
      ],
      "#ffe066",
    ),
  )
}

function lightning(ops: any[], x: number, y: number, s: number, color: string) {
  ops.push(
    polyline(
      [
        [x, y],
        [x + s * 0.5, y - s * 0.55],
        [x + s * 0.1, y - s * 0.45],
        [x + s * 0.65, y - s * 1.15],
      ],
      color,
      Math.max(1.5, s * 0.26),
    ),
  )
}

function heartOps(x: number, y: number, s: number, color: string) {
  return [
    circle(x - s * 0.38, y - s * 0.15, s * 0.42, color),
    circle(x + s * 0.38, y - s * 0.15, s * 0.42, color),
    poly(
      [
        [x - s * 0.74, y + 0.02],
        [x + s * 0.74, y + 0.02],
        [x, y + s * 1.05],
      ],
      color,
    ),
  ]
}

export function buildFrame(pets: Pet[], mode: Mode, t: number) {
  const ops: any[] = []
  const sorted = pets.slice().sort((a, b) => a.y - b.y)
  for (const p of sorted) drawPet(ops, p, mode, t)
  for (const p of pets) drawMoodFx(ops, p, mode, t)
  return ops
}

function drawPet(ops: any[], p: Pet, mode: Mode, t: number) {
  const k = p.size / 80
  const rate = mode === "working" ? 2.1 : mode === "happy" ? 1.7 : 1
  const tt = t * rate + p.seed * 10
  const moving = Math.hypot(p.vx, p.vy) > 14
  const hopT = p.hop > 0 ? Math.min(1, Math.max(0, 1 - p.hop / 0.45)) : 0
  const air = p.hop > 0 ? Math.sin(hopT * Math.PI) : 0
  const bob = Math.sin(tt * (moving ? 9 : 2.2)) * (moving ? 2.4 : 1.25) * k - air * 13
  const droop = mode === "sad" ? 3 * k : 0
  const shadowScale = 1 - Math.min(0.4, air * 0.028)

  // Ground shadow
  ops.push(rect(p.x - 26 * k * shadowScale, p.y + 31 * k, 52 * k * shadowScale, 9 * k, 4.5 * k, "#00000030"))

  const dir = p.facing
  const cx = p.x
  const cy = p.y + bob + droop
  const X = (x: number) => cx + x * k * dir
  const Y = (y: number) => cy + y * k
  const P = (x: number, y: number): number[] => [X(x), Y(y)]
  const R = (r: number) => Math.max(0.1, r * k)
  const blink = ((t + p.seed * 3.1) % (3.2 + p.seed * 2.5)) < 0.13
  const ctx: Ctx = { X, Y, P, R, k, tt, t, p, mode, blink, mirror: dir }

  switch (p.species) {
    case "pikachu":
      drawPikachu(ops, ctx)
      break
    case "charizard":
      drawCharizard(ops, ctx)
      break
    case "greninja":
      drawGreninja(ops, ctx)
      break
    case "lucario":
      drawLucario(ops, ctx)
      break
    case "mewtwo":
      drawMewtwo(ops, ctx)
      break
  }
}

type Ctx = {
  X: (x: number) => number
  Y: (y: number) => number
  P: (x: number, y: number) => number[]
  R: (r: number) => number
  k: number
  tt: number
  t: number
  p: Pet
  mode: Mode
  blink: boolean
  mirror: number
}

// ---------------------------------------------------------------------------
// Pikachu
// ---------------------------------------------------------------------------

function drawPikachu(ops: any[], ctx: Ctx) {
  const { X, Y, P, R, tt, t, k, mode, blink } = ctx
  const earW = Math.sin(tt * 4) * 2.2
  const tailW = Math.sin(tt * 3 + 1) * 3
  const YEL = "#ffd93b"
  const YEL_D = "#fff3bf"
  const OUT = "#b8860b"
  const DARK = "#2b2b2b"

  // lightning-bolt tail (behind body)
  ops.push(
    poly(
      [
        P(-14, 10),
        P(-32, 2 + tailW * 0.4),
        P(-26, -6 + tailW * 0.4),
        P(-42, -14 + tailW * 0.6),
        P(-33, -22 + tailW * 0.6),
        P(-50, -40 + tailW),
        P(-25, -29 + tailW * 0.7),
        P(-31, -19 + tailW * 0.6),
        P(-13, -3 + tailW * 0.2),
      ],
      YEL,
      OUT,
      R(1.6),
    ),
  )
  // brown root of the tail
  ops.push(poly([P(-14, 10), P(-27, 4 + tailW * 0.4), P(-21, -2 + tailW * 0.3), P(-10, 4)], "#b0702c", OUT, R(1.2)))

  // body + belly + feet
  ops.push(circle(X(0), Y(9), R(19), YEL, OUT, R(1.8)))
  ops.push(circle(X(3), Y(13), R(11), YEL_D))
  ops.push(circle(X(-3), Y(27), R(5.5), YEL, OUT, R(1.2)))
  ops.push(circle(X(12), Y(27), R(5.5), YEL, OUT, R(1.2)))
  // back stripes
  ops.push(polyline([P(-12, 1), P(-6, 3)], "#b0702c", R(2.8)))
  ops.push(polyline([P(-11, 7), P(-5, 9)], "#b0702c", R(2.8)))

  // ears
  ops.push(poly([P(-4, -28), P(-16 + earW, -52), P(4 - earW * 0.5, -33)], YEL, OUT, R(1.5)))
  ops.push(poly([P(-12 + earW * 0.7, -43), P(-16 + earW, -52), P(-6 + earW * 0.3, -45)], DARK))
  ops.push(poly([P(8, -33), P(17 + earW, -56), P(24, -29)], YEL, OUT, R(1.5)))
  ops.push(poly([P(15 + earW * 0.6, -48), P(17 + earW, -56), P(21, -40)], DARK))

  // head
  ops.push(circle(X(8), Y(-16), R(16.5), YEL, OUT, R(1.8)))

  // cheeks
  ops.push(circle(X(-2), Y(-9), R(4.2), "#ff5a5a"))
  ops.push(circle(X(19), Y(-10), R(4), "#ff5a5a"))

  // eyes
  if (blink) {
    ops.push(polyline([P(-1, -18), P(4, -18)], DARK, R(2.2)))
    ops.push(polyline([P(12, -19), P(17, -19)], DARK, R(2.2)))
  } else {
    ops.push(circle(X(1), Y(-18), R(3), DARK))
    ops.push(circle(X(15), Y(-19), R(3), DARK))
    ops.push(circle(X(1.9), Y(-19), R(1.05), "#ffffff"))
    ops.push(circle(X(15.9), Y(-20), R(1.05), "#ffffff"))
  }

  // nose + smile
  ops.push(circle(X(8), Y(-12), R(1.2), DARK))
  ops.push(polyline([P(4, -8), P(8, -5.5), P(12, -8)], "#6a4a1a", R(1.6)))

  // electric sparks while working / celebrating
  if (mode === "working" || mode === "happy") {
    const cols = ["#ffe14d", "#fff6b0"]
    const a = Math.sin(t * 13) * 2
    lightning(ops, X(-56 - a), Y(-34), R(10), cols[0])
    lightning(ops, X(-40 + a), Y(-48), R(7), cols[1])
    lightning(ops, X(27), Y(-24), R(7), cols[Math.round(t * 6) % 2])
    ops.push(circle(X(22), Y(-9), R(1.6), "#fff6b0"))
    ops.push(circle(X(-6), Y(-8), R(1.6), "#fff6b0"))
  }
  void k
}

// ---------------------------------------------------------------------------
// Charizard
// ---------------------------------------------------------------------------

function drawCharizard(ops: any[], ctx: Ctx) {
  const { X, Y, P, R, tt, t, mode, blink } = ctx
  const flap = Math.sin(tt * 6) * 6.5
  const tailSway = Math.sin(tt * 2.8) * 3
  const ORG = "#ff8a3c"
  const ORG_L = "#ffa25e"
  const OUT = "#a84a18"
  const CREAM = "#ffe3ad"
  const WING = "#2f8f9c"
  const WING_L = "#3aa7b5"
  const WOUT = "#1c5e66"
  const hot = mode === "working" || mode === "happy"

  // tail
  ops.push(polyline([P(-12, 14), P(-30, 24 + tailSway * 0.4), P(-44, 16 + tailSway), P(-50, 7 + tailSway)], ORG, R(10)))
  ops.push(polyline([P(-13, 14), P(-30, 24 + tailSway * 0.4), P(-44, 16 + tailSway)], ORG_L, R(3.2)))

  // tail flame (always burning; bigger while working)
  const fl = hot ? 11 : 7.5
  const fsway = Math.sin(t * 9) * 2
  flame(ops, X(-52), Y(1 + tailSway * 0.8), R(fl), t, hot ? "big" : "small")
  if (hot) {
    ops.push(circle(X(-60 + fsway), Y(-18), R(2.2), "#ffb347"))
    ops.push(circle(X(-44 - fsway), Y(-24), R(1.8), "#ff5d3d"))
    ops.push(circle(X(-70 + fsway * 0.5), Y(-8), R(1.5), "#ffe066"))
  }

  // far wing
  ops.push(
    poly(
      [
        P(-6, -12),
        P(-32, -46 - flap * 0.4),
        P(-56, -34 - flap * 0.4),
        P(-46, -22 - flap * 0.2),
        P(-41, -8),
        P(-26, -11),
        P(-12, -2),
      ],
      WING,
      WOUT,
      R(1.5),
    ),
  )

  // body + belly
  ops.push(circle(X(0), Y(9), R(21), ORG, OUT, R(1.8)))
  ops.push(circle(X(4), Y(14), R(13), CREAM))

  // legs
  ops.push(circle(X(-5), Y(28), R(6.5), ORG, OUT, R(1.5)))
  ops.push(circle(X(14), Y(28), R(6.5), ORG, OUT, R(1.5)))
  ops.push(circle(X(17), Y(30), R(1.8), CREAM))
  ops.push(circle(X(-2), Y(30), R(1.8), CREAM))

  // arm
  ops.push(circle(X(16), Y(8), R(5.5), ORG, OUT, R(1.4)))

  // near wing
  ops.push(
    poly(
      [
        P(-2, -10),
        P(-24, -41 - flap),
        P(-51, -29 - flap),
        P(-41, -17 - flap * 0.4),
        P(-35, -3),
        P(-21, -7),
        P(-8, 4),
      ],
      WING_L,
      WOUT,
      R(1.8),
    ),
  )
  ops.push(polyline([P(-10, -8), P(-25, -30 - flap), P(-43, -23 - flap)], "#257a86", R(1.6)))
  ops.push(polyline([P(-11, -4), P(-24, -8), P(-34, -4)], "#257a86", R(1.4)))

  // head crest horns
  ops.push(poly([P(-1, -29), P(-5, -43), P(8, -32)], ORG, OUT, R(1.4)))
  ops.push(poly([P(10, -33), P(11, -47), P(20, -31)], ORG, OUT, R(1.4)))

  // head + snout
  ops.push(circle(X(11), Y(-18), R(15), ORG, OUT, R(1.8)))
  ops.push(circle(X(24), Y(-13), R(8), ORG_L, OUT, R(1.5)))
  ops.push(circle(X(23), Y(-8), R(5), CREAM))

  // eye + brow
  if (blink) {
    ops.push(polyline([P(14, -21), P(20, -21)], "#1c2a44", R(2.2)))
  } else {
    ops.push(circle(X(17), Y(-21), R(3), "#1c2a44"))
    ops.push(circle(X(17.9), Y(-22), R(1.05), "#ffffff"))
  }
  ops.push(polyline([P(11, -27), P(21, -25.5)], "#7a3410", R(2.2)))

  // nostril + mouth + fang
  ops.push(circle(X(29), Y(-15), R(1.1), "#7a3410"))
  ops.push(polyline([P(18, -7), P(24, -5), P(29, -8)], "#7a3410", R(1.4)))
  ops.push(poly([P(23, -7.5), P(25, -3.8), P(26.5, -7.5)], "#fff8ea"))
}

// ---------------------------------------------------------------------------
// Greninja
// ---------------------------------------------------------------------------

function drawGreninja(ops: any[], ctx: Ctx) {
  const { X, Y, P, R, tt, t, mode, blink } = ctx
  const wave = Math.sin(tt * 4.5) * 3.5
  const fin = Math.sin(tt * 5) * 1.5
  const BLU = "#3e6fd6"
  const BLU_D = "#2b4fa8"
  const BLU_L = "#d6ecff"
  const OUT = "#223f88"
  const PINK = "#ff6f91"
  const hot = mode === "working" || mode === "happy"

  // scarf tongue tail trailing behind
  ops.push(polyline([P(18, -1), P(29, 1 + wave * 0.4), P(40, -4 + wave)], PINK, R(5.5)))
  ops.push(poly([P(38, -7 + wave), P(48, -3 + wave), P(39, 0 + wave)], PINK))

  // body + chest + legs
  ops.push(circle(X(0), Y(9), R(18), BLU, OUT, R(1.8)))
  ops.push(circle(X(3), Y(13), R(10.5), BLU_L))
  ops.push(circle(X(-4), Y(28), R(6), BLU, OUT, R(1.5)))
  ops.push(circle(X(12), Y(28), R(6), BLU, OUT, R(1.5)))

  // back head fin
  ops.push(poly([P(-6, -20), P(-21, -27 + fin), P(-10, -9)], BLU_D, OUT, R(1.4)))

  // head
  ops.push(circle(X(8), Y(-16), R(16), BLU, OUT, R(1.8)))

  // head crest points
  ops.push(poly([P(-2, -27), P(-6, -41), P(6, -32)], BLU_D, OUT, R(1.4)))
  ops.push(poly([P(8, -32), P(13, -46 + fin), P(18, -31)], BLU_D, OUT, R(1.4)))

  // eyes: white with yellow iris
  if (blink) {
    ops.push(polyline([P(-3, -19), P(4, -19)], "#ffffff", R(2.2)))
    ops.push(polyline([P(11, -20), P(18, -20)], "#ffffff", R(2.2)))
  } else {
    ops.push(circle(X(1), Y(-19), R(4.3), "#ffffff"))
    ops.push(circle(X(15), Y(-20), R(4.3), "#ffffff"))
    ops.push(circle(X(2), Y(-19), R(2.1), "#ffd93b"))
    ops.push(circle(X(15.6), Y(-20), R(2.1), "#ffd93b"))
    ops.push(circle(X(2.2), Y(-19), R(0.95), "#1a2434"))
    ops.push(circle(X(15.8), Y(-20), R(0.95), "#1a2434"))
  }

  // dark eye mask line
  ops.push(polyline([P(-4, -23), P(4, -24)], BLU_D, R(1.6)))

  // pink tongue scarf wrapped around neck
  ops.push(polyline([P(-12, -1), P(0, 3), P(14, 1), P(22, -2)], PINK, R(7)))
  ops.push(polyline([P(-12, -1), P(0, 3), P(14, 1)], "#ff9bb3", R(2.2)))

  // water shuriken while working / celebrating
  if (hot) {
    const sx = X(27)
    const sy = Y(0)
    const s = R(9 + Math.sin(t * 10) * 1.2)
    const a = t * 5
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    const R2 = (x: number, y: number): number[] => [sx + x * ca - y * sa, sy + x * sa + y * ca]
    ops.push(poly([R2(0, -s), R2(s * 0.34, -s * 0.34), R2(s, 0), R2(s * 0.34, s * 0.34), R2(0, s), R2(-s * 0.34, s * 0.34), R2(-s, 0), R2(-s * 0.34, -s * 0.34)], "#7fe3ff", "#3d8fcc", R(1.2)))
    ops.push(circle(sx, sy, R(2.2), "#ffffff"))
  }
}

// ---------------------------------------------------------------------------
// Lucario
// ---------------------------------------------------------------------------

function drawLucario(ops: any[], ctx: Ctx) {
  const { X, Y, P, R, tt, t, mode, blink } = ctx
  const earW = Math.sin(tt * 4 + 1) * 1.8
  const sway = Math.sin(tt * 3) * 2.5
  const BLU = "#4a86d4"
  const BLU_D = "#2f5fa8"
  const CREAM = "#f5e6b8"
  const DARK = "#2b303c"
  const OUT = "#254a86"
  const hot = mode === "working" || mode === "happy"

  // aura dreads behind the head
  ops.push(polyline([P(-8, -25), P(-20 - sway * 0.3, -13), P(-16 - sway * 0.5, 4)], DARK, R(5.5)))
  ops.push(polyline([P(-4, -22), P(-13 - sway * 0.2, -8), P(-10, 6)], "#3c4250", R(3.5)))

  // far ear
  ops.push(poly([P(-6, -28), P(-12, -50 + earW), P(2, -34)], BLU, OUT, R(1.5)))
  ops.push(poly([P(-5, -32), P(-9, -44 + earW), P(0, -35)], DARK))

  // body + torso + legs
  ops.push(circle(X(0), Y(9), R(18), BLU, OUT, R(1.8)))
  ops.push(circle(X(4), Y(13), R(11), CREAM))
  ops.push(circle(X(-4), Y(28), R(6), DARK, "#1a1d24", R(1.3)))
  ops.push(circle(X(12), Y(28), R(6), DARK, "#1a1d24", R(1.3)))

  // chest spike
  ops.push(poly([P(8, 3), P(12, 12), P(16, 3)], CREAM, "#b9a878", R(1.1)))

  // arm
  ops.push(circle(X(17), Y(6), R(5), BLU, OUT, R(1.4)))
  ops.push(circle(X(20), Y(9), R(2.2), CREAM))

  // near ear
  ops.push(poly([P(8, -32), P(17 + earW, -52), P(22, -30)], BLU, OUT, R(1.5)))
  ops.push(poly([P(11, -34), P(17 + earW, -45), P(20, -33)], DARK))

  // head
  ops.push(circle(X(8), Y(-16), R(16), BLU, OUT, R(1.8)))

  // black eye mask
  ops.push(
    poly([P(-6, -23), P(6, -27), P(23, -24), P(23, -15), P(12, -12), P(2, -14), P(-6, -16)], DARK),
  )

  // red eyes
  if (blink) {
    ops.push(polyline([P(-1, -18), P(5, -18)], "#ff8a8a", R(2)))
    ops.push(polyline([P(11, -19), P(17, -19)], "#ff8a8a", R(2)))
  } else {
    ops.push(circle(X(2), Y(-18), R(2.9), "#e04545"))
    ops.push(circle(X(14), Y(-19), R(2.9), "#e04545"))
    ops.push(circle(X(2.9), Y(-19), R(1), "#ffffff"))
    ops.push(circle(X(14.9), Y(-20), R(1), "#ffffff"))
  }

  // snout
  ops.push(circle(X(21), Y(-11), R(6.5), CREAM, "#b9a878", R(1.2)))
  ops.push(circle(X(26), Y(-13), R(2), DARK))
  ops.push(polyline([P(18, -7), P(22, -6), P(26, -8)], "#6b5a3a", R(1.3)))

  // aura sphere while working / celebrating
  if (hot) {
    const pulse = Math.sin(t * 8) * 1.6
    const ox = X(31)
    const oy = Y(-2 + Math.sin(t * 5) * 3)
    ops.push(ring(ox, oy, R(8.5 + pulse), "#6fd6ff", R(2)))
    ops.push(circle(ox, oy, R(5.2 + pulse * 0.4), "#8fe1ff"))
    ops.push(circle(ox - R(1.6), oy - R(1.6), R(1.6), "#ffffff"))
    ops.push(circle(X(38), Y(-16), R(1.8), "#b6f0ff"))
    ops.push(circle(X(24), Y(-26), R(1.4), "#6fd6ff"))
  }
}

// ---------------------------------------------------------------------------
// Mewtwo
// ---------------------------------------------------------------------------

function drawMewtwo(ops: any[], ctx: Ctx) {
  const { X, Y, P, R, tt, t, mode, blink } = ctx
  const tailW = Math.sin(tt * 2.8 + 1) * 4.5
  const earW = Math.sin(tt * 3.5) * 1.4
  const LIL = "#d6c4f0"
  const LIL_D = "#b99be0"
  const OUT = "#8f6fc0"
  const TAIL = "#8e5ac9"
  const EYE = "#6b3fa0"
  const hot = mode === "working" || mode === "happy"

  // tail
  ops.push(
    polyline(
      [P(-12, 16), P(-32, 22 + tailW * 0.3), P(-46, 10 + tailW * 0.6), P(-40, -6 + tailW), P(-52, -20 + tailW * 1.2)],
      TAIL,
      R(7),
    ),
  )
  ops.push(circle(X(-53), Y(-22 + tailW * 1.2), R(4.6), TAIL))

  // body + belly
  ops.push(circle(X(0), Y(10), R(16.5), LIL, OUT, R(1.8)))
  ops.push(circle(X(3), Y(14), R(10), LIL_D))

  // legs
  ops.push(circle(X(-2), Y(28), R(5.5), LIL_D, OUT, R(1.3)))
  ops.push(circle(X(12), Y(28), R(5.5), LIL_D, OUT, R(1.3)))

  // arms
  ops.push(circle(X(-13), Y(6), R(4.5), LIL, OUT, R(1.3)))
  ops.push(circle(X(16), Y(3), R(5), LIL, OUT, R(1.4)))

  // ears
  ops.push(poly([P(-2, -30), P(-8, -44 + earW), P(7, -33)], LIL, OUT, R(1.4)))
  ops.push(poly([P(13, -34), P(22, -46 + earW), P(23, -28)], LIL, OUT, R(1.4)))

  // head
  ops.push(circle(X(9), Y(-17), R(16.5), LIL, OUT, R(1.8)))

  // eyes
  if (blink) {
    ops.push(polyline([P(-1, -20), P(5, -20)], EYE, R(2.2)))
    ops.push(polyline([P(12, -21), P(18, -21)], EYE, R(2.2)))
  } else {
    ops.push(circle(X(1), Y(-20), R(3.1), EYE))
    ops.push(circle(X(16), Y(-21), R(3.1), EYE))
    ops.push(circle(X(1.9), Y(-21), R(1.05), "#ffffff"))
    ops.push(circle(X(16.9), Y(-22), R(1.05), "#ffffff"))
  }

  // muzzle details
  ops.push(circle(X(22), Y(-13), R(1.2), OUT))
  ops.push(polyline([P(12, -7), P(16, -5.5), P(20, -8)], "#7a5aa8", R(1.4)))

  // psychic ring + orbiting orbs while working / celebrating
  if (hot) {
    const pulse = Math.sin(t * 6) * 1.8
    const ox = X(29)
    const oy = Y(-3)
    ops.push(ring(ox, oy, R(8 + pulse), "#b28cff", R(2)))
    ops.push(circle(ox, oy, R(3.2 + pulse * 0.3), "#d9c7f2"))
    const a = t * 4
    ops.push(circle(ox + Math.cos(a) * R(11), oy + Math.sin(a) * R(11), R(1.9), "#b28cff"))
    ops.push(circle(ox + Math.cos(a + Math.PI) * R(11), oy + Math.sin(a + Math.PI) * R(11), R(1.5), "#8fe1ff"))
  }
}

// ---------------------------------------------------------------------------
// Shared mood effects (sleepy Zs, need-you bubble, sparkles, hearts, sad drop)
// ---------------------------------------------------------------------------

function drawMoodFx(ops: any[], p: Pet, mode: Mode, t: number) {
  const k = p.size / 80

  // sleepy Zs while resting
  if (mode === "idle" && p.wait > 0.8) {
    const phase = (t * 0.45 + p.seed * 3) % 1
    for (let i = 0; i < 2; i++) {
      const ph = (phase + i * 0.5) % 1
      const zx = p.x + p.facing * (22 + ph * 12) * k
      const zy = p.y - (42 + ph * 20) * k
      const s = (5 + ph * 3) * k
      ops.push(
        polyline(
          [
            [zx, zy],
            [zx + s, zy],
            [zx, zy + s],
            [zx + s, zy + s],
          ],
          "#7aa7ff",
          Math.max(1.6, 2.4 * k),
        ),
      )
    }
  }

  // "!" bubble when OpenCode is waiting for the user
  if (mode === "waiting") {
    const float = Math.sin(t * 4 + p.seed * 10) * 2
    const bx = p.x + p.facing * 16 * k
    const by = p.y - 58 * k + float
    const bw = 22 * k
    const bh = 25 * k
    ops.push(
      poly(
        [
          [bx - 4 * k, by + bh / 2 - 2 * k],
          [bx + 4 * k, by + bh / 2 - 2 * k],
          [bx, by + bh / 2 + 6 * k],
        ],
        "#fff7ea",
        "#3b2a20",
        Math.max(1.1, 1.5 * k),
      ),
    )
    ops.push(rect(bx - bw / 2, by - bh / 2, bw, bh, 8 * k, "#fff7ea", "#3b2a20", Math.max(1.1, 1.5 * k)))
    ops.push(rect(bx - 2 * k, by - 8 * k, 4 * k, 10 * k, 2 * k, "#ff6b6b"))
    ops.push(circle(bx, by + 5.5 * k, 2.3 * k, "#ff6b6b"))
  }

  // sparkles while working or celebrating
  if (mode === "working" || mode === "happy") {
    const cols = ["#ffd166", "#fff2b0", "#ffb3c1"]
    for (let i = 0; i < 2; i++) {
      const a = t * 2.4 + i * Math.PI + p.seed * 7
      const sx = p.x + Math.cos(a) * (36 + i * 8) * k
      const sy = p.y - 8 * k + Math.sin(a) * (22 + i * 6) * k
      const ss = (4.2 + Math.sin(t * 6 + i * 2 + p.seed * 5) * 1.4) * k
      ops.push(star(sx, sy, ss, cols[(i + p.idx) % 3]))
    }
  }

  // floating hearts for a short celebration after a task succeeds
  if (mode === "happy") {
    for (let i = 0; i < 2; i++) {
      const ph = (t * 0.6 + p.seed + i * 0.5) % 1
      const hx = p.x + (i === 0 ? -1 : 1) * (18 + i * 6) * k + Math.sin(t * 3 + i + p.seed * 6) * 4
      const hy = p.y - (48 + ph * 26) * k
      const hs = (5.5 - ph * 1.5) * k
      for (const op of heartOps(hx, hy, hs, i === 0 ? "#ff6b8b" : "#ff9aa2")) ops.push(op)
    }
  }

  // a little blue drop when a task failed
  if (mode === "sad") {
    const dy = (t * 0.5 + p.seed) % 1
    const dx = p.x + p.facing * 26 * k
    const yy = p.y - (16 + dy * 14) * k
    const s = 3.4 * k
    ops.push(circle(dx, yy, s, "#6fb7ff"))
    ops.push(poly([[dx - s, yy - 1], [dx, yy - s * 2.4], [dx + s, yy - 1]], "#6fb7ff"))
  }
}
