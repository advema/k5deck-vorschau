// Quansheng UV-K5 programming protocol, read-only. Follows CHIRP's uvk5.py driver and k5prog (both reverse engineered):
// frame = AB CD, length (LE16), payload+CRC16 XOR-obfuscated, DC BA. 38400 8N1.

const XOR = [22, 108, 20, 230, 46, 145, 13, 64, 33, 53, 213, 64, 19, 3, 233, 128]
const SESSION = [0x6a, 0x39, 0x57, 0x64] // any 4 bytes; the radio echoes them
export const MEM_SIZE = 0x2000 // 8 KB EEPROM on stock radios
export const CAL_START = 0x1e00 // calibration lives in the last 512 bytes
const BLOCK = 0x80

export const xor = (data) => data.map((b, i) => b ^ XOR[i % XOR.length])

export function crc16(data) {
  let crc = 0
  for (const b of data) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

/** one command frame for the radio */
export function frame(payload) {
  const c = crc16(payload)
  const body = xor(Uint8Array.from([...payload, c & 0xff, c >> 8]))
  return Uint8Array.from([0xab, 0xcd, payload.length & 0xff, payload.length >> 8, ...body, 0xdc, 0xba])
}

/** finds one reply in buf: {payload, rest} or null while incomplete; junk before AB CD is skipped */
export function unframe(buf) {
  let i = 0
  while (i + 1 < buf.length && !(buf[i] === 0xab && buf[i + 1] === 0xcd)) i++
  if (buf.length - i < 4) return null
  const len = buf[i + 2] | (buf[i + 3] << 8)
  const end = i + 4 + len + 4
  if (buf.length < end) return null
  if (buf[end - 2] !== 0xdc || buf[end - 1] !== 0xba) throw new Error('Antwort beschädigt (Ende fehlt)')
  return { payload: xor(buf.slice(i + 4, i + 4 + len)), rest: buf.slice(end) }
}

export const helloCmd = () => Uint8Array.from([0x14, 0x05, 0x04, 0x00, ...SESSION])
export const readCmd = (offset, size) => Uint8Array.from([0x1b, 0x05, 0x08, 0x00, offset & 0xff, offset >> 8, size, 0, ...SESSION])

/** printable text from offset until the first non-printable byte */
export function text(data, from, max) {
  let s = ''
  for (let i = from; i < Math.min(data.length, from + max); i++) {
    if (data[i] < 0x20 || data[i] > 0x7e) break
    s += String.fromCharCode(data[i])
  }
  return s.trim()
}

// tone tables as in CHIRP's uvk5 driver: the radio stores an index into these
export const CTCSS = [67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4, 100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3, 131.8, 136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2, 165.5, 167.9, 171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5, 203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1]
export const DCS = [23, 25, 26, 31, 32, 36, 43, 47, 51, 53, 54, 65, 71, 72, 73, 74, 114, 115, 116, 122, 125, 131, 132, 134, 143, 145, 152, 155, 156, 162, 165, 172, 174, 205, 212, 223, 225, 226, 243, 244, 245, 246, 251, 252, 255, 261, 263, 265, 266, 271, 274, 306, 311, 315, 325, 331, 332, 343, 346, 351, 356, 364, 365, 371, 411, 412, 413, 423, 431, 432, 445, 446, 452, 454, 455, 462, 464, 465, 466, 503, 506, 516, 523, 526, 532, 546, 565, 606, 612, 624, 627, 631, 632, 654, 662, 664, 703, 712, 723, 731, 732, 734, 743, 754]

/** bands a German radio amateur meets on this radio */
export const BANDS = [
  { id: 'ukw', name: 'UKW-Radio', lo: 87.5, hi: 108 },
  { id: 'air', name: 'Flugfunk', lo: 108, hi: 137 },
  { id: '2m', name: '2-m-Band', lo: 144, hi: 146 },
  { id: 'free', name: 'Freenet', lo: 149, hi: 149.2 },
  { id: 'sea', name: 'Seefunk', lo: 156, hi: 162.1 },
  { id: '70cm', name: '70-cm-Band', lo: 430, hi: 440 },
  { id: 'pmr', name: 'PMR446', lo: 446, hi: 446.2 },
]
export const bandOf = (mhz) => BANDS.find((b) => mhz >= b.lo && mhz < b.hi)?.id ?? 'other'

function tone(flag, code) {
  if (flag === 1) return CTCSS[code] != null ? `${CTCSS[code].toFixed(1).replace('.', ',')} Hz` : `CTCSS ?${code}`
  if (flag === 2 || flag === 3) return DCS[code] != null ? `D${String(DCS[code]).padStart(3, '0')}${flag === 3 ? 'I' : 'N'}` : `DCS ?${code}`
  return ''
}

/** 200 memory channels, 16 bytes each from 0x0000 (layout as in CHIRP's uvk5 driver); names (10 chars) from 0x0F50 */
export function channels(mem) {
  const out = []
  const v = new DataView(mem.buffer, mem.byteOffset, mem.byteLength)
  for (let n = 0; n < 200; n++) {
    const at = n * 16
    const f = v.getUint32(at, true)
    if (f === 0 || f === 0xffffffff || f < 1_800_000 || f > 130_000_000) continue
    const mhz = f / 100_000
    const off = v.getUint32(at + 4, true)
    const dir = mem[at + 11] & 0x0f // 0 simplex, 1 plus, 2 minus
    const shift = dir === 1 || dir === 2 ? off / 100_000 : 0
    out.push({
      n: n + 1,
      mhz,
      name: text(mem, 0x0f50 + n * 16, 10),
      shift: dir === 2 ? -shift : shift,
      rxTone: tone(mem[at + 10] & 0x0f, mem[at + 8]),
      txTone: tone(mem[at + 10] >> 4, mem[at + 9]),
      mod: ['FM', 'AM', 'USB'][mem[at + 11] >> 4] ?? 'FM',
      power: ['Niedrig', 'Mittel', 'Hoch'][(mem[at + 12] >> 2) & 3] ?? 'Niedrig',
      narrow: !!(mem[at + 12] & 2),
      band: bandOf(mhz),
    })
  }
  return out
}

/** writes one channel into a memory image: for the demo and the self-check, never sent to a radio */
export function putChannel(mem, n, { mhz, name = '', shift = 0, ctcss = null, mod = 0, power = 2, narrow = false }) {
  const at = (n - 1) * 16
  const v = new DataView(mem.buffer, mem.byteOffset, mem.byteLength)
  mem.fill(0, at, at + 16)
  v.setUint32(at, Math.round(mhz * 100_000), true)
  v.setUint32(at + 4, Math.round(Math.abs(shift) * 100_000), true)
  const t = ctcss == null ? -1 : CTCSS.indexOf(ctcss)
  if (t >= 0) (mem[at + 9] = t), (mem[at + 10] = 0x10) // TX tone only, as usual for repeaters
  mem[at + 11] = (mod << 4) | (shift > 0 ? 1 : shift < 0 ? 2 : 0)
  mem[at + 12] = (power << 2) | (narrow ? 2 : 0)
  mem.fill(0xff, 0x0f50 + (n - 1) * 16, 0x0f50 + n * 16)
  mem.set(new TextEncoder().encode(name.slice(0, 10)), 0x0f50 + (n - 1) * 16)
}

/** talks to an open Web Serial port */
export class K5 {
  constructor(port) {
    this.port = port
    this.buf = new Uint8Array(0)
    this.reader = port.readable.getReader()
    this.writer = port.writable.getWriter()
  }

  async send(payload) {
    await this.writer.write(frame(payload))
  }

  async reply(ms = 1500) {
    const until = Date.now() + ms
    for (;;) {
      const r = unframe(this.buf)
      if (r) return (this.buf = r.rest), r.payload
      const left = until - Date.now()
      if (left <= 0) throw new Error('Keine Antwort vom Funkgerät')
      let timer
      const chunk = await Promise.race([this.reader.read(), new Promise((res) => (timer = setTimeout(() => res({ timeout: true }), left)))])
      clearTimeout(timer)
      if (chunk.done) throw new Error('Verbindung zum Kabel getrennt')
      if (chunk.value) this.buf = Uint8Array.from([...this.buf, ...chunk.value])
    }
  }

  /** returns the firmware version string, e.g. "2.01.32" */
  async hello() {
    for (let i = 0; i < 4; i++) {
      this.buf = new Uint8Array(0)
      await this.send(helloCmd())
      try {
        const p = await this.reply(1000)
        if (p[0] === 0x15 && p[1] === 0x05) return text(p, 4, 16)
      } catch (e) {
        if (i === 3) throw e
      }
    }
    throw new Error('Unerwartete Antwort')
  }

  async read(offset, size) {
    await this.send(readCmd(offset, size))
    const p = await this.reply()
    if (p[0] !== 0x1c || p[1] !== 0x05) throw new Error('Unerwartete Antwort beim Lesen')
    return p.slice(8, 8 + size)
  }

  /** whole EEPROM in 128-byte blocks; progress(0..1) */
  async dump(progress) {
    const mem = new Uint8Array(MEM_SIZE)
    for (let o = 0; o < MEM_SIZE; o += BLOCK) {
      mem.set(await this.read(o, BLOCK), o)
      progress?.((o + BLOCK) / MEM_SIZE)
    }
    return mem
  }

  async close() {
    await this.reader.cancel().catch(() => {})
    this.reader.releaseLock()
    this.writer.releaseLock()
    await this.port.close().catch(() => {})
  }
}
