# cursor-cli-acp-server

通过 Cursor CLI 的 ACP 能力把 `agent acp` 包装成一个本地 HTTP API Server，并提供两套兼容接口：

- OpenAI 风格：`/v1/responses`
- OpenAI 风格：`/v1/completions`
- OpenAI 风格：`/v1/chat/completions`
- OpenAI 风格：`/v1/models` / `/v1/models/:model`
- Anthropic 风格：`/v1/messages`

底层调用链是：

`HTTP request -> AI SDK -> @mcpc-tech/acp-ai-provider -> agent acp -> Cursor CLI`

## 已验证

- 本机 `agent acp` 可正常启动 ACP server
- `@mcpc-tech/acp-ai-provider` 可直接与 Cursor CLI 交互
- OpenAI 非流式
- OpenAI SSE 流式
- OpenAI Responses 非流式
- OpenAI Responses SSE 流式
- OpenAI legacy Completions 非流式
- OpenAI legacy Completions SSE 流式
- OpenAI response retrieve / delete / input_items
- Anthropic 非流式
- Anthropic SSE 流式
- 持久 ACP session 管理

## 依赖前提

1. 已安装 Cursor CLI，且本机存在 `agent` 命令
2. 已登录 Cursor CLI：

```bash
agent login
agent about
```

`agent acp` 在本机测试中需要显式使用 `cursor_login` 认证方式。

## 启动

```bash
pnpm install
pnpm build
pnpm exec tsx src/index.ts
```

默认监听：

```bash
http://0.0.0.0:8787
```

也可以直接跑连通性测试：

```bash
pnpm test:acp
```

## 环境变量

- `PORT`: 默认 `8787`
- `HOST`: 默认 `0.0.0.0`
- `CURSOR_ACP_COMMAND`: 默认 `agent`
- `CURSOR_ACP_ARGS`: 默认 `acp`
- `CURSOR_AUTH_METHOD_ID`: 默认 `cursor_login`
- `ACP_WORKSPACE_CWD`: 传给 ACP session 的工作目录，默认当前目录
- `CURSOR_SESSION_DELAY_MS`: 某些 agent 初始化较慢时可加延迟

`CURSOR_ACP_ARGS` 支持两种写法：

```bash
CURSOR_ACP_ARGS="acp"
CURSOR_ACP_ARGS='["acp"]'
```

## 接口

### Health

```bash
curl http://127.0.0.1:8787/health
```

### List Models

```bash
curl http://127.0.0.1:8787/v1/models
```

这会返回 Cursor 当前可用模型，以及 ACP session 可用 mode。

查询单个模型：

```bash
curl http://127.0.0.1:8787/v1/models/default%5B%5D
```

### OpenAI Responses

非流式：

```bash
curl -s http://127.0.0.1:8787/v1/responses \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "input": "Reply with exactly: RESPONSE_OK"
  }'
```

流式：

```bash
curl -N http://127.0.0.1:8787/v1/responses \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "stream": true,
    "input": "Reply with exactly: RESPONSE_STREAM_OK"
  }'
```

retrieve / input_items / delete：

```bash
curl http://127.0.0.1:8787/v1/responses/<response-id>
curl http://127.0.0.1:8787/v1/responses/<response-id>/input_items
curl -X DELETE http://127.0.0.1:8787/v1/responses/<response-id>
```

`previous_response_id`：

```bash
curl -s http://127.0.0.1:8787/v1/responses \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "previous_response_id": "<response-id>",
    "input": "Ignore the previous answer. Reply with exactly: CHAIN_OK"
  }'
```

说明：

- `responses` 路由默认会创建并复用 Cursor ACP session
- 所以响应头通常会带 `x-cursor-session-id`
- `previous_response_id` 优先复用同一个 ACP session，而不是单纯重放整段历史文本

### OpenAI Legacy Completions

非流式：

```bash
curl -s http://127.0.0.1:8787/v1/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "prompt": "Reply with exactly: COMPLETION_OK"
  }'
```

流式：

```bash
curl -N http://127.0.0.1:8787/v1/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "stream": true,
    "prompt": "Reply with exactly: COMPLETION_STREAM_OK"
  }'
```

### OpenAI Chat Completions

非流式：

```bash
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "messages": [
      { "role": "user", "content": "Reply with exactly: OPENAI_OK" }
    ]
  }'
```

流式：

```bash
curl -N http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Reply with exactly: STREAM_OK" }
    ]
  }'
```

### Anthropic Messages

非流式：

```bash
curl -s http://127.0.0.1:8787/v1/messages \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "max_tokens": 64,
    "messages": [
      { "role": "user", "content": "Reply with exactly: ANTHROPIC_OK" }
    ]
  }'
```

流式：

```bash
curl -N http://127.0.0.1:8787/v1/messages \
  -H 'content-type: application/json' \
  -d '{
    "model": "default[]",
    "stream": true,
    "max_tokens": 64,
    "messages": [
      { "role": "user", "content": "Reply with exactly: ANTHROPIC_STREAM_OK" }
    ]
  }'
```

## Session 扩展

OpenAI / Anthropic 标准接口本身不覆盖 ACP 的“长期会话”能力，所以这里额外做了轻量扩展。

### 创建持久 session

```bash
curl -i -X POST http://127.0.0.1:8787/acp/sessions \
  -H 'content-type: application/json' \
  -d '{}'
```

返回头里会带：

```bash
x-cursor-session-id: <session-id>
```

### 在后续请求中复用 session

```bash
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -H 'x-cursor-session-id: <session-id>' \
  -d '{
    "model": "default[]",
    "messages": [
      { "role": "user", "content": "What did I ask previously?" }
    ]
  }'
```

### 让服务自动创建持久 session

非流式请求：

- 传 `x-cursor-persist-session: true`
- 响应头会返回 `x-cursor-session-id`

流式请求：

- 传 `x-cursor-persist-session: true`
- session id 会通过 SSE 注释行返回：

```text
: x-cursor-session-id=<session-id>
```

### 切换 Cursor mode

可以通过 header 指定：

```bash
x-cursor-mode: agent
x-cursor-mode: plan
x-cursor-mode: ask
```

## 当前限制

- 目前只稳定支持文本消息；图片/文件块还没有做协议映射
- 没有实现用户自定义 HTTP tools 回调；当前依赖 Cursor/ACP 自身的工具能力
- ACP 不提供标准 token usage，因此 usage 统一返回 `0`
- OpenAI / Anthropic 的部分高级字段目前会被忽略
- `embeddings` / `images` / `audio` / `moderations` 目前会明确返回 `501`

## 代码结构

- `src/lib/cursor-acp.ts`: ACP provider 和 session 管理
- `src/lib/routes.ts`: OpenAI / Anthropic 兼容路由
- `src/lib/message-utils.ts`: 请求消息格式转换
- `src/lib/http-compat.ts`: SSE 和响应对象格式化
- `src/scripts/test-acp.ts`: 底层 ACP 冒烟测试

## 参考

- [Cursor CLI ACP 文档](https://cursor.com/docs/cli/acp)
- [AI SDK community provider: @mcpc-tech/acp-ai-provider](https://ai-sdk.dev/providers/community-providers/acp)
- [@mcpc-tech/acp-ai-provider npm](https://www.npmjs.com/package/@mcpc-tech/acp-ai-provider)
- [ACP 协议](https://agentclientprotocol.com/)
