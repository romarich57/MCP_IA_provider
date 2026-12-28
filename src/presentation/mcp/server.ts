import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';
import { VERSION } from '../../bootstrap/version.ts';
import { registerAgentTools } from './agent-tools.ts';
import type { McpServerOptions } from './api-port.ts';
import { INSTRUCTIONS } from './instructions.ts';
import { failure, success } from './tool-helpers.ts';
import { registerWorkflowTools } from './workflow-tools.ts';

interface ToolSpec<Shape extends z.ZodRawShape> {
  title: string;
  description: string;
  inputSchema: Shape;
  outputSchema: z.ZodObject;
  readOnly?: boolean;
  destructive?: boolean;
}

export type ToolRegistrar = <Shape extends z.ZodRawShape>(
  name: string,
  spec: ToolSpec<Shape>,
  run: (input: z.output<z.ZodObject<Shape>>, signal: AbortSignal) => Promise<unknown>,
) => void;

export function createMcpServer(api: McpServerOptions): McpServer {
  const server = new McpServer(
    { name: 'mcp-agent-orchestrator', title: 'Orchestrateur d’agents', version: VERSION },
    { instructions: INSTRUCTIONS },
  );
  const tool: ToolRegistrar = (name, spec, run) => {
    const annotations = { readOnlyHint: spec.readOnly ?? false, destructiveHint: spec.destructive ?? false, openWorldHint: !spec.readOnly };
    const handler = async (input: unknown, extra: { signal: AbortSignal }): Promise<ReturnType<typeof success>> => {
      try {
        return success(await run(input as never, extra.signal));
      } catch (error) {
        return failure(error);
      }
    };
    server.registerTool(
      name,
      { title: spec.title, description: spec.description, inputSchema: spec.inputSchema, outputSchema: spec.outputSchema, annotations },
      handler as never,
    );
  };
  registerAgentTools(tool, server, api);
  registerWorkflowTools(tool, server, api);
  return server;
}

/** Serveur vide pour un sous-agent : il ne voit aucun outil, donc ne peut pas déléguer à son tour. */
export function createInertServer(): McpServer {
  return new McpServer(
    { name: 'mcp-agent-orchestrator', version: VERSION },
    { instructions: 'Disabled: this session is itself a sub-agent of the orchestrator.' },
  );
}
