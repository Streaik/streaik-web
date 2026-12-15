# streaik-web

A browser-based AI chat client with streaming, provider switching, Agents, [MCP](https://modelcontextprotocol.io/), [Skills](https://agentskills.io), [Plugins](https://agent-plugins.org), files and rich response rendering.

Connect compatible AI APIs, agent runtimes and MCP servers directly from the client.

[![streaik-web](./assets/screenshot_web.png)](https://chat.streaik.com)

The chat client supports:

- **Streaming chat** with rich message rendering, charts and interactive UI
- **Steering and message queues** steer during runs when supported or queue a follow-up until the route can send it
- **Provider and model switching** across gateway and direct APIs
- **Multi-protocol routing** with API Chat, Responses, Messages and Chat Completions
- **Model discovery** with catalogs, favorites and filters
- **Provider settings** with native options and metadata passthrough
- **Agents and workflows** with multi-agent orchestration and execution activity
- **Decisions** with intelligent model and agent routing
- **Realtime voice** with bidirectional audio and streaming playback
- **Realtime worlds** with keyboard and text steering and inline recordings in the conversation
- **Agent Plugins** combining Skills, MCP servers and supporting resources
- **MCP** tools, resources, prompts, elicitation, completions and tasks
- **Tool execution** with parallel calls, approvals and execution activity
- **Local tools** with conversation history management, skill discovery and versioned skill editing
- **Server-side tools** with native web search, code execution and MCP
- **Skills** with reusable instructions and supporting files
- **Search** with client-side full-text, vector and hybrid search
- **Files** with a browser-local library of uploads and conversation files, reusable from composers
- **File editing in chat** use native Anthropic, OpenAI or the Canvas plugin on other providers
- **Conversation history** with local persistence and full-text search
- **Speech** with streaming synthesis, downloadable audio and Read aloud
- **Transcriptions** with realtime transcription, dictation and file processing
- **Images** with generation and provider-specific options
- **Videos** with asynchronous generation, job tracking and inline playback
- **Benchmarks** with repeatable multi-model comparisons
- **Usage analytics** with token consumption and cost tracking
- **Performance metrics** with TTFT and TPS
- **Authentication** with BYOK and Microsoft Entra
- **Multi-theme UI** with shadcn, Fluent, HTML, Bootstrap and Material UI, each with light, dark, and system color modes

### Soniox Omnio

With an Interactions-enabled Soniox project configured on the gateway, select **Omnio v1** on the Gateway chat route and use **Start voice session**. Enabled client tools that can run without an approval execute immediately; Soniox-managed tools run upstream. The transcript and tool outcomes are saved as ordinary conversation messages, so another model can continue the chat.

For a live smoke test, speak a turn, type a turn, ask for an enabled tool such as Date time, and interrupt a spoken reply. Stop the session, reopen the conversation, and continue with a text model. Confirm that the interrupted reply contains only the words Soniox reported as heard.
- **Localization** with multilingual support
- **Model capabilities** across language, audio, images, video, embeddings and reranking

Documentation: https://ai.streaik.net/scalar  
App: https://chat.streaik.com

## Local mode

Use [local.streaik.com](https://local.streaik.com) with the standalone Windows runtimes:

- [streaik-gateway](https://github.com/Streaik/streaik-gateway/releases/latest)
- [streaik-agents](https://github.com/Streaik/streaik-agents)

The browser app connects to AI and Agents running on your own PC.

## Windows desktop

A standalone, Windows 11 native application built with WinUI 3. The AI gateway and Agents runtime runs on your own machine.

- Streaming chat with model and agent switching
- MCP tools and resources, Skills and local conversation history
- Native Windows UI with light, dark and high-contrast themes
- Local and remote runtime switching

**Repository:** [streaik-windows](https://github.com/Streaik/streaik-windows)

