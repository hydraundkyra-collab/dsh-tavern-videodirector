// 视频导演台：楼层底部播放器（纯视图）
import { TURN_VIEW } from './styles.mjs'

export function createTurnVideo(React) {
  const h = React.createElement
  const { useState, useEffect, useRef } = React

  return function TurnVideo({ info, turn, onOpen }) {
    const [index, setIndex] = useState(0)
    const [collapsed, setCollapsed] = useState(false)
    const videoRef = useRef(null)
    const segments = Array.isArray(info?.segments) ? info.segments : []
    const final = info?.final || null
    useEffect(() => { setIndex(0) }, [final?.url, segments.length])
    if (!final && !segments.length) return null
    const playlist = !final
    const current = playlist ? segments[Math.min(index, segments.length - 1)] : null
    const src = final ? final.url : current?.url
    const label = final
      ? `🎞 第 ${turn} 轮剧情视频 · ${final.seconds}s`
      : `🎞 第 ${turn} 轮视频片段 ${Math.min(index, segments.length - 1) + 1}/${segments.length}（共 ${info.total} 段，尚未拼接成片）`
    return h('div', { style: TURN_VIEW.wrap, 'data-videodirector-turn': String(turn) },
      h('div', { style: TURN_VIEW.head },
        h('span', null, label),
        h('span', { style: { flex: '1 1 auto' } }),
        playlist && segments.length > 1
          ? h('button', { type: 'button', style: TURN_VIEW.btn, disabled: index <= 0, onClick: () => setIndex(i => Math.max(0, i - 1)) }, '上一段')
          : null,
        playlist && segments.length > 1
          ? h('button', { type: 'button', style: TURN_VIEW.btn, disabled: index >= segments.length - 1, onClick: () => setIndex(i => Math.min(segments.length - 1, i + 1)) }, '下一段')
          : null,
        onOpen ? h('button', { type: 'button', style: TURN_VIEW.btn, onClick: onOpen }, '导演台') : null,
        h('button', { type: 'button', style: TURN_VIEW.btn, onClick: () => setCollapsed(v => !v) }, collapsed ? '展开' : '收起')),
      collapsed
        ? null
        : h('video', {
          key: src,
          ref: videoRef,
          src,
          controls: true,
          playsInline: true,
          preload: 'metadata',
          autoPlay: playlist && index > 0,
          style: TURN_VIEW.video,
          onEnded: playlist ? () => setIndex(i => (i + 1 < segments.length ? i + 1 : i)) : undefined,
        }))
  }
}
