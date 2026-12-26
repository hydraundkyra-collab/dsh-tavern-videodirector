// 视频导演台前端：响应式状态仓库
export function createInitialState() {
  return {
    gameId: '',
    env: null,
    envLoading: false,
    config: null,
    configDraft: null,
    configSaving: false,
    llmCatalog: [],
    turnList: [],
    latestTurn: 0,
    turnInput: '',
    turn: 0,
    project: null,
    storyboardInfo: null,
    loading: false,
    busyLabel: '',
    error: '',
    notice: '',
    selectedIds: [],
    promptDrafts: {},
    expanded: {},
    previewId: '',
    showSettings: false,
    turnVideos: { gameId: '', turns: {} },
  }
}

export function createStore() {
  let state = createInitialState()
  const listeners = new Set()
  return {
    getState: () => state,
    setState(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch
      if (!next || typeof next !== 'object') return state
      state = { ...state, ...next }
      for (const listener of [...listeners]) {
        try { listener() } catch { /* ignore */ }
      }
      return state
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reset(patch = {}) {
      state = { ...createInitialState(), ...patch }
      for (const listener of [...listeners]) {
        try { listener() } catch { /* ignore */ }
      }
    },
  }
}
