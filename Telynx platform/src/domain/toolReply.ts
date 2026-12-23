/** What a tool returns to the assistant. `messageForAgent` says what to do next. */
export interface ToolReply extends Record<string, unknown> {
  success: boolean;
  status?: string;
  messageForAgent: string;
}
