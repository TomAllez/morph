import { z, type ZodRawShape } from 'zod'
import type { AgentTool, ToolResult } from './types.ts'

/**
 * Declaring a tool once, for every provider (I1).
 *
 * The handler is written against the schema's inferred type, and the arguments
 * are parsed before it sees them. That parse is not ceremony: an MCP server
 * validates for us, and a chat API does not — it hands back whatever JSON the
 * model emitted, including a number where a string was asked for. Without this
 * the two providers would differ in exactly the place a difference is hardest
 * to see.
 */
export function defineTool<Shape extends ZodRawShape>(
  name: string,
  description: string,
  parameters: Shape,
  run: (args: z.output<z.ZodObject<Shape>>) => Promise<ToolResult>,
): AgentTool {
  const schema = z.object(parameters)
  return {
    name,
    description,
    parameters,
    run: async (args) => {
      const parsed = schema.safeParse(args)
      if (!parsed.success) {
        // Returned, not thrown: wrong arguments are a thing the agent can fix
        // on its next attempt, and only if it is told what was wrong (I7).
        return {
          text: `Invalid arguments for ${name}: ${parsed.error.issues
            .map((issue) => `${issue.path.join('.') || '(root)'} — ${issue.message}`)
            .join('; ')}`,
          isError: true,
        }
      }
      return run(parsed.data)
    },
  }
}

/**
 * The JSON Schema a chat API wants, derived from the same shape the MCP server
 * gets.
 *
 * `$schema` is dropped because some APIs reject unknown top-level keys and none
 * of them need it. `additionalProperties: false` is added because the opposite
 * failure — a model inventing a field, the field being ignored, and the tool
 * quietly doing something else — is the one that costs a build.
 */
export function parameterSchema(tool: AgentTool): Record<string, unknown> {
  const schema = z.toJSONSchema(z.object(tool.parameters), { io: 'input' }) as Record<
    string,
    unknown
  >
  const { $schema: _ignored, ...rest } = schema
  return { ...rest, additionalProperties: false }
}
