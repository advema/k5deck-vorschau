// K5Deck: read a Quansheng UV-K5 in the browser (Web Serial). Read only: nothing is ever written to the radio.
import { BANDS, CAL_START, K5, MEM_SIZE, channels, putChannel } from './k5.js'

const KEY = 'k5deck.v1'
const BAND_COLOR = { ukw: 'var(--pink)', air: 'var(--amber)', '2m': 'var(--mint)', free: 'var(--lime)', sea: 'var(--sky)', '70cm': 'var(--sky)', pmr: 'var(--violet)', other: 'var(--line-2)' }
const BAND_NAME = Object.fromEntries([...BANDS.map((b) => [b.id, b.name]), ['other', 'Sonstige']])
// EEPROM regions (CHIRP's uvk5 layout); 64 blocks of 128 bytes
const REGIONS = [
  { name: 'Kanäle', from: 0x0000, to: 0x0c80, c: 'var(--orange)' },
  { name: 'Kanalnamen', from: 0x0f50, to: 0x1bd0, c: 'var(--sky)' },
  { name: 'Kalibrierung', from: CAL_START, to: MEM_SIZE, c: 'var(--mint)' },
  { name: 'Einstellungen und Sonstiges', from: 0, to: MEM_SIZE, c: 'var(--violet)' },
]
const regionOf = (block) => REGIONS.find((r) => block * 128 >= r.from && block * 128 < r.to)

const $ = (id) => document.getElementById(id)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const mhz = (f) => f.toLocaleString('de-DE', { minimumFractionDigits: 4, maximumFractionDigits: 5 })
const day = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const when = (t) => new Date(t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '')

let S = { status: 'idle', progress: 0, fw: '', mem: null, readAt: 0, demo: false, error: '', band: 'all', q: '', sel: 0 }
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null')
  if (saved?.mem) S = { ...S, status: 'done', fw: saved.fw, readAt: saved.readAt, demo: !!saved.demo, mem: Uint8Array.from(atob(saved.mem), (c) => c.charCodeAt(0)) }
} catch { /* fresh start */ }
const keep = () => {
  try { localStorage.setItem(KEY, JSON.stringify({ fw: S.fw, readAt: S.readAt, demo: S.demo, mem: btoa(String.fromCharCode(...S.mem)) })) } catch { /* storage full or blocked: still works for this visit */ }
}

function toast(msg) {
  const t = $('toast')
  t.textContent = msg
  t.hidden = false
  clearTimeout(toast.t)
  toast.t = setTimeout(() => (t.hidden = true), 4000)
}

function save(name, data, type) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([data], { type }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

// ---------- reading ----------

async function readRadio() {
  if (!('serial' in navigator)) return toast('Dieser Browser kann nicht auf USB zugreifen. Bitte Chrome oder Edge am Computer verwenden.')
  let port
  try {
    port = await navigator.serial.requestPort()
  } catch {
    return // picker closed
  }
  let k5
  set({ status: 'reading', progress: 0, error: '' })
  try {
    await port.open({ baudRate: 38400 })
    k5 = new K5(port)
    const fw = await k5.hello()
    set({ fw })
    const mem = await k5.dump((p) => progress(p))
    set({ status: 'done', mem, readAt: Date.now(), demo: false, band: 'all', q: '', sel: 0 })
    keep()
    toast('Ausgelesen und im Browser gemerkt. Jetzt am besten die Sicherung speichern.')
  } catch (e) {
    const m = e instanceof DOMException && e.name === 'InvalidStateError' ? 'Der Anschluss ist belegt. CHIRP oder andere Programme schließen.' : e instanceof Error ? e.message : String(e)
    set({ status: S.mem ? 'done' : 'idle', error: m })
  } finally {
    if (k5) await k5.close()
    else await port.close().catch(() => {})
  }
}

function demo() {
  const mem = new Uint8Array(MEM_SIZE).fill(0xff)
  const list = [
    { mhz: 145.5, name: '2m Anruf' }, { mhz: 144.8, name: 'APRS', narrow: false }, { mhz: 145.8, name: 'ISS' },
    { mhz: 145.6, name: 'Relais R0', shift: -0.6, ctcss: 77.0 }, { mhz: 145.6625, name: 'Relais R5', shift: -0.6, ctcss: 77.0 }, { mhz: 145.7375, name: 'Relais R11', shift: -0.6, ctcss: 123.0 },
    { mhz: 433.5, name: '70cm Anruf' }, { mhz: 439.025, name: 'Relais 70', shift: -7.6, ctcss: 67.0 }, { mhz: 438.6, name: 'DMR-Relais', shift: -7.6 },
    { mhz: 446.00625, name: 'PMR 1', narrow: true, power: 0 }, { mhz: 446.09375, name: 'PMR 8', narrow: true, power: 0 },
    { mhz: 149.025, name: 'Freenet 1', narrow: true, power: 0 }, { mhz: 121.5, name: 'Flug Not', mod: 1 }, { mhz: 118.1, name: 'Tower', mod: 1 },
    { mhz: 156.8, name: 'Kanal 16' }, { mhz: 98.4, name: 'UKW Radio' },
  ]
  list.forEach((c, i) => putChannel(mem, i + 1, c))
  set({ status: 'done', mem, fw: '2.01.32', readAt: Date.now(), demo: true, error: '', band: 'all', q: '', sel: 0 })
}

// ---------- rendering ----------

function set(p) {
  S = { ...S, ...p }
  render()
}

function progress(p) {
  S.progress = p
  const done = Math.round(p * 64)
  document.querySelectorAll('#map i').forEach((el, i) => {
    el.classList.toggle('on', i < done)
    el.classList.toggle('cur', i === done)
  })
  const fill = $('fill')
  if (fill) fill.style.width = `${p * 100}%`
  const pct = $('pct')
  if (pct) pct.textContent = `${Math.round(p * 100)} %`
}

const mapHtml = (filled) =>
  `<div class="map" id="map" aria-hidden="true">${Array.from({ length: 64 }, (_, i) => `<i class="${i < filled ? 'on' : ''}" style="--c:${regionOf(i).c}"></i>`).join('')}</div>
   <div class="legend">${REGIONS.map((r) => `<span style="--c:${r.c}">${r.name}</span>`).join('')}</div>`

function render() {
  const st = $('state')
  st.className = `state ${S.demo ? 'demo' : S.status === 'reading' ? 'busy' : S.mem ? 'ok' : ''}`
  st.textContent = S.demo ? 'Demo · keine echten Daten' : S.status === 'reading' ? 'Lese aus …' : S.mem ? `Firmware ${S.fw || 'unbekannt'}` : 'Nicht verbunden'
  $('read').disabled = S.status === 'reading'
  $('read').textContent = S.mem && !S.demo ? 'Erneut auslesen' : 'Funkgerät auslesen'
  $('demo').hidden = !!S.mem && !S.demo
  $('demo').textContent = S.demo ? 'Demo schließen' : 'Demo ansehen'

  const err = S.error
    ? `<p class="notice" role="alert"><b>Auslesen hat nicht geklappt: ${esc(S.error)}</b>Stecker bis zum Anschlag in die Buchse drücken (beide Stifte, das ist beim UV-K5 oft stramm), Funkgerät normal einschalten und den Anschluss des Kabels wählen. Danach das Funkgerät einmal aus- und wieder einschalten.</p>`
    : ''

  if (S.status === 'reading') {
    $('inhalt').innerHTML = `${err}<section class="panel"><div class="panel-head"><h2>Speicher wird gelesen</h2><span class="spacer"></span><span class="big" id="pct">0 %</span></div>
      <div class="panel-body">${S.fw ? `<p style="margin:0 0 12px">Funkgerät meldet sich mit Firmware <b>${esc(S.fw)}</b>.</p>` : '<p style="margin:0 0 12px">Funkgerät wird angesprochen …</p>'}
      ${mapHtml(0)}<div class="bar"><i id="fill" style="width:0"></i></div><p class="hint">8 KB in 64 Blöcken. Nur lesen, am Gerät wird nichts verändert. Kabel währenddessen nicht bewegen.</p></div></section>`
    return progress(S.progress)
  }

  if (!S.mem) {
    $('inhalt').innerHTML = `${err}<div class="intro">
      <section class="panel hero"><h2>Dein UV-K5 im Browser</h2>
        <p>Firmware ablesen, alle Kanäle sehen und die Kalibrierdaten sichern, bevor jemals etwas geflasht wird.</p>
        <ol class="steps">
          <li><div><b>Kabel einstecken</b>Den Doppelstecker fest in die Buchse an der Seite drücken, bis er ganz drin ist. Den USB-Stecker in den Computer.</div></li>
          <li><div><b>Funkgerät einschalten</b>Ganz normal, ohne Tasten zu halten.</div></li>
          <li><div><b>„Funkgerät auslesen“ klicken</b>Chrome fragt nach dem Anschluss. Das Kabel heißt meist „USB Serial“, „CH340“ oder „PL2303“.</div></li>
        </ol>
        <p class="safe">Nur lesen. K5Deck schreibt nichts ins Funkgerät.</p>
      </section>
      <section class="panel"><div class="panel-head"><h2>Was im Speicher steckt</h2></div><div class="panel-body">${mapHtml(0)}
        <p class="hint">Der EEPROM-Speicher hat 8 KB. Die letzten 512 Byte sind die Kalibrierung: Werte aus der Fabrik für Sendeleistung und Empfang. Die gibt es nirgends neu, deshalb zuerst sichern.</p>
        ${'serial' in navigator ? '' : '<p class="notice"><b>Dieser Browser kann nicht auf USB zugreifen.</b>Bitte Chrome oder Edge am Computer verwenden. Die Demo geht überall.</p>'}
      </div></section></div>`
    return
  }

  const ch = channels(S.mem)
  const present = [...new Set(ch.map((c) => c.band))]
  const order = [...BANDS.map((b) => b.id), 'other'].filter((b) => present.includes(b))
  $('inhalt').innerHTML = `${err}
    <div class="row">
      <section class="panel pass"><div class="panel-head"><h2>Gerätepass</h2>${S.demo ? '<span class="tag" style="--c:var(--violet)">Demo</span>' : ''}</div><div class="panel-body"><dl>
        <div><dt class="label">Firmware</dt><dd>${esc(S.fw || '—')}</dd></div>
        <div><dt class="label">Kanäle belegt</dt><dd>${ch.length} / 200</dd></div>
        <div><dt class="label">Ausgelesen</dt><dd>${when(S.readAt)}</dd></div>
      </dl></div></section>
      <section class="panel"><div class="panel-head"><h2>Sicherungen</h2></div><div class="panel-body files">
        <button class="btn primary" id="f-all" type="button"><span>Komplette Sicherung<small>alle 8 KB als .bin</small></span></button>
        <button class="btn" id="f-cal" type="button"><span>Nur Kalibrierung<small>512 Byte ab 0x1E00</small></span></button>
        <button class="btn" id="f-csv" type="button"><span>Kanalliste als CSV<small>für Excel oder Numbers</small></span></button>
      </div></section>
      <section class="panel"><div class="panel-head"><h2>Speicher</h2></div><div class="panel-body">${mapHtml(64)}</div></section>
    </div>
    <section class="panel"><div class="panel-head"><h2>Frequenzskala</h2><span class="label">${ch.length} Kanäle auf ${order.length} Bereichen</span></div>
      <div class="panel-body scale">${order.map((b) => scaleBand(b, ch.filter((c) => c.band === b))).join('') || '<p class="empty">Keine Kanäle belegt.</p>'}</div></section>
    <section class="panel"><div class="panel-head"><h2>Kanäle</h2>
      <div class="filters" role="group" aria-label="Nach Bereich filtern">${['all', ...order].map((b) => `<button type="button" class="chip" data-band="${b}" aria-pressed="${S.band === b}" style="--c:${BAND_COLOR[b] ?? 'var(--text)'}">${b === 'all' ? 'Alle' : esc(BAND_NAME[b])}</button>`).join('')}</div>
      <span class="spacer"></span><input class="search" id="q" type="search" placeholder="Name oder Frequenz" aria-label="Kanäle durchsuchen" value="${esc(S.q)}"></div>
      <div class="tablewrap"><table><thead><tr><th class="num">Nr.</th><th>Name</th><th class="num">Frequenz MHz</th><th class="num">Ablage</th><th>Ton senden</th><th>Ton empfangen</th><th>Leistung</th><th>Breite</th><th>Art</th><th>Bereich</th></tr></thead>
      <tbody id="rows"></tbody></table></div></section>`

  $('f-all').onclick = () => save(`uv-k5-sicherung-${day(S.readAt)}${S.demo ? '-demo' : ''}.bin`, S.mem, 'application/octet-stream')
  $('f-cal').onclick = () => save(`uv-k5-kalibrierung-${day(S.readAt)}${S.demo ? '-demo' : ''}.bin`, S.mem.slice(CAL_START), 'application/octet-stream')
  $('f-csv').onclick = () => save(`uv-k5-kanaele-${day(S.readAt)}.csv`, '﻿Nr;Name;Frequenz MHz;Ablage MHz;Ton senden;Ton empfangen;Leistung;Breite;Art;Bereich\n' + ch.map((c) => [c.n, c.name, mhz(c.mhz), c.shift ? c.shift.toLocaleString('de-DE') : '', c.txTone, c.rxTone, c.power, c.narrow ? 'schmal' : 'breit', c.mod, BAND_NAME[c.band]].join(';')).join('\n'), 'text/csv')
  document.querySelectorAll('[data-band]').forEach((b) => (b.onclick = () => set({ band: b.dataset.band })))
  $('q').oninput = (e) => ((S.q = e.target.value), rows(ch))
  document.querySelectorAll('.needle').forEach((n) => (n.onclick = () => pick(+n.dataset.n)))
  rows(ch)
}

function scaleBand(id, list) {
  const b = BANDS.find((x) => x.id === id)
  const lo = b?.lo ?? Math.min(...list.map((c) => c.mhz))
  const hi = b?.hi ?? Math.max(...list.map((c) => c.mhz)) + 0.001
  return `<div class="band" style="--c:${BAND_COLOR[id]};--w:${110 + list.length * 16}px">
    <header>${esc(BAND_NAME[id])}<span>${list.length} ${list.length === 1 ? 'Kanal' : 'Kanäle'}</span></header>
    <div class="track">${list.map((c) => `<button type="button" class="needle ${S.sel === c.n ? 'sel' : ''}" data-n="${c.n}" style="left:${(((c.mhz - lo) / (hi - lo)) * 92 + 4).toFixed(2)}%" data-tip="${esc(`${c.n} · ${c.name || 'ohne Namen'} · ${mhz(c.mhz)} MHz`)}" aria-label="${esc(`Kanal ${c.n}, ${c.name || 'ohne Namen'}, ${mhz(c.mhz)} Megahertz`)}"></button>`).join('')}</div>
    <div class="ends"><span>${lo.toLocaleString('de-DE')}</span><span>${hi.toLocaleString('de-DE', { maximumFractionDigits: 2 })} MHz</span></div></div>`
}

function rows(ch) {
  const q = S.q.trim().toLowerCase().replace(',', '.')
  const list = ch.filter((c) => (S.band === 'all' || c.band === S.band) && (!q || c.name.toLowerCase().includes(q) || String(c.mhz).includes(q) || String(c.n) === q))
  $('rows').innerHTML = list.length
    ? list.map((c) => `<tr id="ch-${c.n}" class="${S.sel === c.n ? 'sel' : ''}"><td class="num">${c.n}</td><td><b>${esc(c.name || '—')}</b></td><td class="num">${mhz(c.mhz)}</td><td class="num">${c.shift ? (c.shift > 0 ? '+' : '−') + Math.abs(c.shift).toLocaleString('de-DE') : '—'}</td><td class="mono">${c.txTone || '—'}</td><td class="mono">${c.rxTone || '—'}</td><td>${c.power}</td><td>${c.narrow ? 'schmal' : 'breit'}</td><td>${c.mod}</td><td><span class="tag" style="--c:${BAND_COLOR[c.band]}">${esc(BAND_NAME[c.band])}</span></td></tr>`).join('')
    : '<tr><td colspan="10" class="empty">Kein Kanal passt.</td></tr>'
}

function pick(n) {
  S.sel = n
  S.band = 'all'
  S.q = ''
  render()
  $(`ch-${n}`)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}

// site-styled tooltip for [data-tip], on hover and keyboard focus
const tip = $('tip')
const showTip = (e) => {
  const el = e.target.closest?.('[data-tip]')
  if (!el) return
  const r = el.getBoundingClientRect()
  tip.textContent = el.dataset.tip
  tip.style.left = `${Math.min(Math.max(150, r.left + r.width / 2), innerWidth - 150)}px`
  tip.style.top = `${r.top - 8}px`
  tip.hidden = false
}
const hideTip = (e) => e.target.closest?.('[data-tip]') && (tip.hidden = true)
addEventListener('pointerover', showTip)
addEventListener('focusin', showTip)
addEventListener('pointerout', hideTip)
addEventListener('focusout', hideTip)
addEventListener('scroll', () => (tip.hidden = true), true)

$('read').onclick = readRadio
$('demo').onclick = () => (S.demo ? (localStorage.removeItem(KEY), set({ status: 'idle', mem: null, demo: false, fw: '' })) : demo())
render()
