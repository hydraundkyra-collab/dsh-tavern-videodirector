// 视频导演台前端装配：注册侧栏面板、楼层底部播放器（registerTurnView after）与楼层菜单动作
import { PLUGIN_ID } from '../rules/constants.mjs'
import { createController } from './controller.mjs'
import { createStore } from './store.mjs'
import { Panel } from './ui/panel.mjs'
import { createTurnVideo } from './ui/turn-video.mjs'

const PANEL_ID = 'videodirector'

function currentChatId() {
  try {
    const context = globalThis.SillyTavern?.getContext?.()
    return String(context?.chatId || '')
  } catch {
    return ''
  }
}

export function createClientPlugin(require) {
  const React = require('react')
  const h = React.createElement
  const { useState, useEffect } = React
  let ui = null

  const store = createStore()
  const controller = createController({ store, getUi: () => ui, getChatId: currentChatId })
  const TurnVideo = createTurnVideo(React)

  function useStore() {
    const [, force] = useState(0)
    useEffect(() => store.subscribe(() => force(v => v + 1)), [])
    return store.getState()
  }

  function PanelRoot({ gameId }) {
    const state = useStore()
    useEffect(() => { if (gameId) void controller.mount(gameId) }, [gameId])
    if (!gameId) return h('div', { style: { padding: 12, opacity: .7 } }, '请先打开一局游戏。')
    return h(Panel, { React, state, actions: controller })
  }

  function openPanelFor(gameId, turn) {
    void (async () => {
      await controller.mount(gameId)
      if (turn) await controller.loadTurn(turn)
    })()
    try { Promise.resolve(ui?.openPanel?.(PANEL_ID, gameId)).catch(() => {}) } catch { /* 旧版酒馆没有 openPanel */ }
  }

  function TurnVideoRoot({ gameId, turn, settled, greeting }) {
    const state = useStore()
    useEffect(() => { if (gameId) void controller.loadTurnVideos(gameId) }, [gameId])
    if (!settled || greeting || !gameId || !turn) return null
    if (state.turnVideos.gameId !== gameId) return null
    const info = state.turnVideos.turns?.[turn]
    if (!info) return null
    return h(TurnVideo, { info, turn, onOpen: () => openPanelFor(gameId, turn) })
  }

  return {
    name: PLUGIN_ID,
    inject: ['tavernUi'],
    apply(context) {
      ui = context.tavernUi
      context.effect(() => () => { controller.dispose(); ui = null })

      try {
        context.tavernUi.registerPanel({ id: PANEL_ID, title: '视频导演台', render: ({ gameId }) => h(PanelRoot, { gameId }) })
      } catch (error) {
        console.warn('[videodirector] 面板注册失败', error)
      }

      try {
        if (typeof context.tavernUi.registerTurnView === 'function') {
          context.tavernUi.registerTurnView({
            id: 'videodirector-player',
            label: '剧情视频',
            placement: 'after',
            render: input => h(TurnVideoRoot, input),
          })
        }
      } catch (error) {
        console.warn('[videodirector] 楼层播放器注册失败', error)
      }

      try {
        context.tavernUi.registerMessageAction({
          id: 'videodirector-open-turn',
          label: '🎞 视频导演',
          when: input => input?.settled === true,
          run: async ({ gameId, turn }) => {
            openPanelFor(gameId, turn)
            return { notice: `已在「视频导演台」面板载入第 ${turn} 轮分镜` }
          },
        })
      } catch (error) {
        console.warn('[videodirector] 楼层动作注册失败', error)
      }

      globalThis.__videodirector = { get state() { return store.getState() }, controller }
      context.effect(() => () => { if (globalThis.__videodirector?.controller === controller) delete globalThis.__videodirector })
    },
  }
}

export default createClientPlugin
