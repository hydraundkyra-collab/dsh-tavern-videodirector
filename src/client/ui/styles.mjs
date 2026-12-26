// 视频导演台：纯样式常量
const badge = (bg, border, color) => ({
  display: 'inline-block',
  padding: '0 6px',
  borderRadius: 4,
  fontSize: 10.5,
  lineHeight: '17px',
  background: bg,
  border: `1px solid ${border}`,
  color,
  whiteSpace: 'nowrap',
})

export const UI = Object.freeze({
  root: { height: '100%', maxHeight: '100%', minHeight: 0, flex: '1 1 auto', overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box', padding: 8, fontSize: 12.5 },
  stack: { display: 'flex', flexDirection: 'column', gap: 9 },
  card: { border: '1px solid rgba(128,128,128,.24)', borderRadius: 7, padding: '7px 8px', display: 'flex', flexDirection: 'column', gap: 6, background: 'rgba(128,128,128,.04)' },
  row: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' },
  title: { fontSize: 13, fontWeight: 700 },
  hint: { fontSize: 11, opacity: .68, lineHeight: 1.45 },
  smallBtn: { fontSize: 11.5, padding: '2px 7px', cursor: 'pointer', whiteSpace: 'nowrap' },
  primaryBtn: { fontSize: 11.5, padding: '3px 9px', cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' },
  dangerBtn: { fontSize: 11.5, padding: '2px 7px', cursor: 'pointer', whiteSpace: 'nowrap', color: '#e57373', border: '1px solid rgba(217,83,79,.45)', borderRadius: 4, background: 'rgba(217,83,79,.1)' },
  input: { fontSize: 12, padding: '2px 5px', boxSizing: 'border-box' },
  textarea: { width: '100%', minHeight: 92, boxSizing: 'border-box', fontSize: 11.5, lineHeight: 1.45, padding: 5, resize: 'vertical', fontFamily: 'inherit' },
  errorBox: { color: '#d9534f', background: 'rgba(217,83,79,.09)', border: '1px solid rgba(217,83,79,.32)', borderRadius: 6, padding: '5px 7px', whiteSpace: 'pre-wrap', fontSize: 11.5 },
  noticeBox: { background: 'rgba(128,128,128,.09)', borderRadius: 6, padding: '4px 7px', fontSize: 11.5, lineHeight: 1.45 },
  warnBox: { padding: '5px 7px', borderRadius: 6, background: 'rgba(201,162,39,.12)', border: '1px solid rgba(201,162,39,.4)', color: '#c49b2e', fontSize: 11.5, lineHeight: 1.45 },
  ok: badge('rgba(64,168,108,.16)', 'rgba(64,168,108,.45)', '#48b878'),
  bad: badge('rgba(217,83,79,.12)', 'rgba(217,83,79,.42)', '#e06b67'),
  warn: badge('rgba(217,155,38,.14)', 'rgba(217,155,38,.4)', '#dba23c'),
  info: badge('rgba(74,144,226,.15)', 'rgba(74,144,226,.4)', '#7ab8ff'),
  muted: badge('rgba(128,128,128,.12)', 'rgba(128,128,128,.32)', 'inherit'),
  thumbs: { display: 'flex', alignItems: 'center', gap: 6 },
  thumb: { width: 74, height: 104, objectFit: 'cover', borderRadius: 5, background: 'rgba(128,128,128,.12)', border: '1px solid rgba(128,128,128,.25)', flex: '0 0 auto' },
  thumbEmpty: { width: 74, height: 104, borderRadius: 5, border: '1px dashed rgba(128,128,128,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10.5, opacity: .6, flex: '0 0 auto', textAlign: 'center' },
  progressTrack: { height: 4, borderRadius: 2, background: 'rgba(128,128,128,.2)', overflow: 'hidden' },
  video: { width: '100%', maxHeight: '60vh', borderRadius: 6, background: '#000', display: 'block' },
  fieldGrid: { display: 'grid', gridTemplateColumns: 'minmax(92px, auto) 1fr', gap: '5px 8px', alignItems: 'center', fontSize: 11.5 },
})

export const TURN_VIEW = Object.freeze({
  wrap: { margin: '10px 0 4px', padding: 8, borderRadius: 10, border: '1px solid rgba(128,128,128,.22)', background: 'rgba(128,128,128,.05)' },
  head: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 6, opacity: .85, flexWrap: 'wrap' },
  video: { width: '100%', maxHeight: '72vh', borderRadius: 8, background: '#000', display: 'block' },
  btn: { fontSize: 11, padding: '1px 7px', cursor: 'pointer' },
})
