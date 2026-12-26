# dsh-tavern-videodirector · 视频导演台

把楼层里配图助手画好的分镜图，按剧情做成一段段首尾帧过渡视频（ComfyUI 本地跑 MiniMax H3），拼接成片后显示在楼层正文底部。

## 工作流程

1. 侧栏打开「视频导演台」面板，或在楼层菜单点「🎞 视频导演」，载入该层分镜（从配图助手读取图片、英文提示词与锚点）。
2. 每两张相邻配图组成一段：第 i 张做首帧、第 i+1 张做尾帧，剧情取两个图位之间的正文；最后一张图可再接一段收尾。
3. 「① AI 写视频提示词」：导演模型参考两张图的提示词与这段正文，写出镜头运动、动作时间线和声音描述，并给出 5–15 秒的时长。
4. 「② 生成未完成的片段」：宿主后台按顺序把工作流提交给 ComfyUI（与官方模板 `video_minimax_h3_i2v` 同构），关掉网页也会继续；可停止、可单段重生。
5. 「③ 拼接成片」：用 ffmpeg 去掉相邻片段重复的那一帧后重新编码为一个 mp4，并放到楼层底部；没拼接时楼层底部按片段顺序连播。

## 安装

1. 在 DSH 酒馆里打开「插件管理」，选择上传 ZIP，选 `dsh-tavern-videodirector-<版本>.zip`。
2. 重启酒馆（或按提示刷新），侧栏会出现「视频导演台」面板。
3. 打开面板 →「⚙ 设置」，填好 ComfyUI 地址（本机默认 `http://127.0.0.1:8188`），点「检查环境」，按提示补齐模型和 ffmpeg。

也可以直接把解压出来的 `dsh-tavern-videodirector` 文件夹放进酒馆数据目录的 `plugins/` 里。

## 需要的环境

- ComfyUI ≥ 0.30（自带 MiniMax H3 节点），以及 `Comfy-Org/MiniMax-H3` 的模型文件：
  - `diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors`（或其他 fl2va 版本）
  - `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`
  - `vae/minimax_h3_video_vae_int8_convrot.safetensors`、`vae/minimax_h3_audio_vae_fp32.safetensors`
  - 可选加速：`loras/minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors`
- ffmpeg：自动查找系统 PATH 和「酒馆目录\tools\ffmpeg\bin」，也可在设置里填路径（Windows 可用 `winget install Gyan.FFmpeg`）。只有「拼接成片」需要它。
- 配图助手插件 `dsh-tavern-drawassistant` v3.3.0 或更新（读取分镜与本地图片）。
- MiniMax H3 模型受 MiniMax H3 Community License 约束，部分地区（如美国、欧盟、英国、韩国）需另行获得许可，请自行阅读最新协议。

视频保存在设置里的输出目录（留空时为用户「视频」文件夹下的 `DSH-VideoDirector`），不修改正文，也不进入主模型上下文。

## 开发

```powershell
node scripts/build.mjs          # 校验分层并打包 client.js
node scripts/build.mjs --check  # 校验 client.js 与 src 同步
node --test --test-force-exit test/*.test.mjs
node scripts/pack.mjs           # 测试通过后生成 dist/dsh-tavern-videodirector-<版本>.zip
```

修改 `src/**` 后需要重新打包并重启酒馆服务。
