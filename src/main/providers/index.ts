import { resolvedProvider } from '../settings.ts'
import { claudeApiProvider } from './claudeApi.ts'
import { claudeCodeProvider } from './claudeCode.ts'
import { mistralProvider } from './mistral.ts'
import type { AgentProvider } from './types.ts'

export type { AgentProvider, AgentRequest, AgentRunEvent, AgentThread, AgentTool, ToolResult } from './types.ts'
export { threadFor } from './types.ts'
export { defineTool } from './tool.ts'

/**
 * The provider in force, built fresh for each turn.
 *
 * Fresh rather than cached because the preference can change between messages:
 * a provider held in a module-level variable would keep answering after the
 * user switched away from it, which is the kind of bug that reads as "the
 * setting does nothing".
 */
export function selectProvider(): AgentProvider {
  const { provider, model, apiKey } = resolvedProvider()
  switch (provider) {
    case 'mistral':
      return mistralProvider(model, apiKey)
    case 'claude-api':
      return claudeApiProvider(model, apiKey)
    case 'claude-code':
      return claudeCodeProvider(model)
  }
}
