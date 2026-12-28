import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { ApiDispatcher } from '../api/dispatcher.ts';
import type { ApiMethod } from '../api/schemas.ts';
import { createMcpServer } from '../mcp/server.ts';

/** MCP par Streamable HTTP, en option. Sans état : un serveur par requête, l'état vit dans le daemon. */
export async function handleMcpRequest(request: Request, dispatcher: ApiDispatcher): Promise<Response> {
  const server = createMcpServer({
    call: (method: ApiMethod, params, signal) => dispatcher.call(method, params, { caller: 'host', signal }),
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
