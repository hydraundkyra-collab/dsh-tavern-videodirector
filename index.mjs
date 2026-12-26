// dsh-tavern-videodirector 宿主入口（薄壳，实现位于 src/{rules,ai,host}/）
import { PLUGIN_ID } from './src/rules/constants.mjs'
import { applyHostPlugin } from './src/host/create-host-plugin.mjs'

export const name = PLUGIN_ID
export const inject = ['tavern', 'webServer']
// 注意：Cordis 会把 apply 的返回值当作卸载函数，这里必须不返回任何值
export async function apply(ctx) {
  await applyHostPlugin(ctx)
}
export default { name, inject, apply }
