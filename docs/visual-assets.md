# 视觉素材记录

## HPC 集群登录页主视觉

- 生成模型：`gpt-image-2`
- 生成时间：2026-07-13
- 使用页面：登录页
- 使用位置：桌面端右侧全高主视觉；窄屏端表单下方图片带
- 源文件：使用 `gpt-image-2` 生成；原始生成文件不随仓库发布
- 前端文件：`public/visual/hpc-cluster-login-hero.webp`
- 输出尺寸：971 x 1619
- 压缩：WebP，质量 86，约 241 KB
- 缓存：作为 Vite 静态资源发布，由 Web 服务器复用缓存，不触发运行时生成
- 替代文本：HPC 集群机柜、超算和智算网络拓扑
- 降级方案：图片不可用时显示深蓝色静态背景，登录表单不受影响
- 环境变量：无；运行时不调用图片生成接口，不向浏览器暴露密钥

### Prompt

Create a production-ready hero image for the right side of a Chinese HPC cluster management platform login screen. Vertical 4:5 composition, premium realistic 3D visualization, a modern high-performance computing data center with several clean server racks, visible GPU/AI compute chassis, supercomputer cabinets, high-speed InfiniBand-like network fabric, and a clear luminous topology connecting compute, storage, management, and AI accelerator nodes. Use deep navy and clean technology blue as the main palette, with restrained cyan and subtle green status lights for contrast. Show real inspectable infrastructure and coherent rack geometry, not abstract bokeh or generic stock imagery. Sophisticated enterprise software visual language, precise, calm, trustworthy, large-scale cluster operations. Main visual focus around the center and upper-middle so the image can crop responsively on desktop and tablet. Keep the lower area slightly calmer for optional interface overlay, but do not include any interface panels. No people, no text, no letters, no numbers, no logo, no watermark, no brand marks, no border, no fake UI, no gradients as standalone decoration. Full-bleed image, sharp detail, balanced lighting, suitable for CSS object-fit: cover.
