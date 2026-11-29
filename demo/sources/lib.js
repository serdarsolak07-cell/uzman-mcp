import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

export function startSource(name, tools) {
  const server = new McpServer({ name, version: "1.0.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { title: tool.title || tool.name, description: tool.description, inputSchema: tool.inputSchema || {} },
      tool.handler,
    );
  }
  server.connect(new StdioServerTransport()).catch((error) => {
    console.error(name + " başlatılamadı: " + error.message);
    process.exit(1);
  });
}

export function text(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}
