# PDS

面向产品经理的 AI 原生产品设计工作台。

## 本地开发

要求：Node.js 20 或更高版本。

```bash
npm install
npm run dev
```

启动后访问：

- Web 工作台：http://127.0.0.1:5173
- 本地服务健康检查：http://127.0.0.1:4310/api/health

开发命令会同时启动 Vite 前端和 Hono 本地服务。当前 DEV-01 提供应用骨架和服务健康检查；本地工作区文件访问在 DEV-02 实现，Codex App Server 对话在 DEV-03 实现。

产品定义和实施约定见 [PRODUCT.md](./PRODUCT.md) 与 [DEVELOPMENT.md](./DEVELOPMENT.md)。
